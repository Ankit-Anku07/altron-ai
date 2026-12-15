/* Zoro UI: voice loop, orb, panels, whiteboard. Plain JS, no build step. */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const TOKEN = window.ALTRON_TOKEN;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const HINDI = /[ऀ-ॿ]/;
  // Roman Hinglish ("Haan yaar, ho gaya") should be spoken by a Hindi/Hinglish voice, not an English one.
  const HINGLISH_WORDS = new Set(("haan nahi nahin kya kyu kyun kyon hai hain hoon hu ho hoga hogi gaya gayi gaye diya di kar karo karna kiya karunga karungi " +
    "kardo karke raha rahi rahe tha thi mera meri mere tera teri tere tumhara tumhari aap aapka aapki tum mujhe tujhe humko apna apni yaar bhai acha accha " +
    "achha theek thik chalo abhi kal aaj bahut bohot kuch sab koi aur lekin bhi toh wala wali dekho batao bolo suno chahiye sakta sakti sakte jaldi bas " +
    "matlab hua hui samajh samjha samjhi pata nahi chal raha chalao bajao lagao bata bolna dena lena jao aao karenge milega mil gaya haa ji").split(" "));
  const looksHinglish = (t) => { const w = String(t).toLowerCase().match(/[a-z]+/g) || []; if (!w.length) return false; const n = w.filter((x) => HINGLISH_WORDS.has(x)).length; return n >= Math.max(1, Math.floor(w.length / 6)); };
  const speaksHindi = (t) => HINDI.test(t) || looksHinglish(t);
  let S = null; // server state
  const AI = () => (S?.settings.ai_name || "Zoro").trim() || "Zoro";
  const MACHINE = () => S?.machine || "computer";      // "Mac", "PC" or "computer"
  const IS_MAC = () => (S?.os || "macOS") === "macOS";
  const AI_HI = () => S?.settings.ai_name_hi || (AI().toLowerCase() === "altron" ? "ऑल्ट्रॉन" : AI());

  // ---------------------------------------------------------------- api
  async function api(path, opts = {}) {
    const headers = { "X-Altron-Token": TOKEN, ...(opts.headers || {}) };
    let body = opts.body;
    if (body && !(body instanceof FormData)) { headers["Content-Type"] = "application/json"; body = JSON.stringify(body); }
    const r = await fetch(path, { method: opts.method || (body ? "POST" : "GET"), headers, body });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
    return r.json();
  }

  let state = "idle"; // idle | sleeping | listening | thinking | speaking
  let wakeOn = localStorage.getItem("altron_wake") === "1";
  let micMuted = localStorage.getItem("altron_micoff") === "1";   // mic mute: Zoro can't listen at all
  let ttsEngine = localStorage.getItem("altron_tts") || "browser";
  let awakeUntil = 0;
  let pendingConfirm = null;
  let sleepAfterSpeech = false;
  let isActive = true;   // only one open Zoro tab speaks and listens

  function setState(s) {
    state = s;
    document.body.dataset.state = s;
    const label = {
      idle: wakeOn ? `Say “${AI()}”` : "Ready",
      sleeping: `Sleeping · say “${AI()}”`,
      listening: "Listening…",
      thinking: "Thinking…",
      speaking: "Speaking",
    }[s];
    $("#statusLine").textContent = label;
  }
  function status(text) { $("#statusLine").textContent = text; }

  function toast(text, ms = 2600) {
    const t = $("#toast");
    t.textContent = text; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------------------------------------------------------------- feed
  const feed = $("#feed");
  function scrollFeed() { const a = $("#scrollArea"); if (a) a.scrollTop = a.scrollHeight; }
  function linkify(s) {
    return esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  }
  function caption(text) { const t = text.length > 220 ? text.slice(0, 217) + "…" : text; $("#faceCaption").textContent = t; const h = $("#heroReply"); if (h) h.textContent = t; }
  function addMsg(who, text, meta) {
    if (who === "bot" || who === "me") caption((who === "me" ? "“" + text + "”" : text));
    feed.querySelector(".empty")?.remove();
    const d = document.createElement("div");
    d.className = "msg " + who;
    d.innerHTML = linkify(text) + (meta ? `<span class="meta">${esc(meta)}</span>` : "");
    feed.appendChild(d); scrollFeed();
    return d;
  }
  // 👍 / 👎 under replies. A 👎 with a note becomes a lesson the assistant follows from then on.
  const fbInfo = new WeakMap();
  function addFeedback(el, asked, reply) {
    fbInfo.set(el, { asked, reply });
    const f = document.createElement("span");
    f.className = "fb";
    f.innerHTML = `<button type="button" data-fb="up" title="Good answer" aria-label="Good answer">👍</button><button type="button" data-fb="down" title="Not right — teach me" aria-label="Not right">👎</button>`;
    el.appendChild(f);
  }
  async function sendFeedback(el, good, note = "") {
    const info = fbInfo.get(el) || {};
    try {
      const r = await api("/api/feedback", { body: { good, asked: info.asked || "", reply: info.reply || "", note } });
      el.querySelector(".fb").innerHTML = `<span class="fb-done">${good ? "👍 Thanks!" : r.result === "lesson" ? "✓ Lesson learned" : "👎 Noted"}</span>`;
      if (r.result === "lesson") { toast("Lesson learned. I'll do it that way from now on."); refresh(); }
    } catch (e) { toast(e.message); }
  }
  feed.addEventListener("click", (e) => {
    const b = e.target.closest("[data-fb]"); if (!b) return;
    const el = b.closest(".msg");
    if (b.dataset.fb === "up") { sendFeedback(el, true); return; }
    if (b.dataset.fb === "send") { sendFeedback(el, false, el.querySelector(".fb input").value.trim()); return; }
    el.querySelector(".fb").innerHTML = `<span class="fb-form"><input type="text" maxlength="280" placeholder="What should I do instead? e.g. “Reply in Hinglish”"><button type="button" data-fb="send">Teach</button></span>`;
    const inp = el.querySelector(".fb input"); inp.focus();
    inp.addEventListener("keydown", (k) => { k.stopPropagation(); if (k.key === "Enter") sendFeedback(el, false, inp.value.trim()); if (k.key === "Escape") sendFeedback(el, false, ""); });
  });

  const acts = new Map();
  function activity(ev) {
    const key = ev.session + "|" + ev.name + "|" + ev.label;
    let el = acts.get(key);
    if (!el || ev.state === "start") {
      el = document.createElement("div");
      el.className = "act";
      el.innerHTML = `<i></i><span></span>`;
      feed.appendChild(el); acts.set(key, el);
    }
    el.className = "act " + (ev.state === "start" ? "" : ev.state);
    const prefix = ev.session && ev.session.startsWith("job:") ? "⟳ background · " : "";
    el.querySelector("span").textContent = prefix + (ev.state === "error" ? ev.label + " — " + ev.error : ev.label);
    el.title = el.querySelector("span").textContent;
    if (ev.state === "start") status(ev.label.length > 60 ? ev.label.slice(0, 58) + "…" : ev.label);
    scrollFeed();
  }

  // ---------------------------------------------------------------- server state & panels
  async function refresh() {
    try { S = await api("/api/state"); } catch (e) { return; }
    const pill = $("#brainPill");
    const label = { claude: "AI · Claude", gemini: "AI · Gemini", openai: "AI · ChatGPT", nvidia: "AI · NVIDIA", local: "Offline AI · " + S.local.model, basic: "Offline basics" }[S.active];
    pill.textContent = label + (S.online ? "" : " · no internet");
    pill.className = "pill " + (["claude", "gemini", "openai", "nvidia"].includes(S.active) ? "ai" : S.active === "local" ? "local" : "offline");
    pill.title = S.active === "claude" ? "Brain: " + S.brain.model : S.active === "gemini" ? "Brain: " + S.gemini.model : S.active === "openai" ? "Brain: ChatGPT (" + S.openai.model + ")" : S.active === "nvidia" ? "Brain: NVIDIA (" + S.nvidia.model + ")" : S.active === "local"
      ? "Running fully on this laptop with Ollama (" + S.local.model + ")" : (S.brain.error || "No AI brain connected. Simple commands still work.");
    setPersona(S.settings.persona, false);
    $("#langSel").value = S.settings.language;
    paintMute(); paintName(); paintUnc();
    voiceUsage = S.voice_usage || voiceUsage; paintVoiceMeter();
    paintClock();
    renderTab(); renderCalls(); startPeer();
    if (!$("#drawer").hidden && !$("#drawer").contains(document.activeElement)) renderSettings();   // don't wipe what's being typed
  }

  function setPersona(p, save = true) {
    document.body.dataset.persona = p;
    document.querySelectorAll(".persona-switch button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.persona === p)));
    if (save) api("/api/settings", { body: { persona: p } }).then((s) => { S = s; toast("Switched to " + p); });
  }
  document.querySelectorAll(".persona-switch button").forEach((b) => b.addEventListener("click", () => setPersona(b.dataset.persona)));
  $("#langSel").addEventListener("change", (e) => api("/api/settings", { body: { language: e.target.value } }).then((s) => (S = s)));

  let tab = "today";
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
    tab = b.dataset.tab;
    document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    renderTab();
    if (window.innerWidth <= 900) document.body.classList.add("sb-open");
  }));

  function when(iso) {
    const t = new Date(iso), now = new Date();
    const tm = t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
    if (t.toDateString() === now.toDateString()) return tm + " today";
    if (t.toDateString() === tomorrow.toDateString()) return tm + " tomorrow";
    return tm + ", " + t.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  }
  const KIND_IC = { alarm: "⏰", timer: "⏱️", reminder: "🔔", routine: "⚡" };

  const TAB_INFO = {
    today: ["Today", "Alarms, reminders and jobs"], memory: ["Memory", "What I know about you"],
    routines: ["Routines & skills", "What I can do for you"], people: ["People", "Contacts and nicknames"],
  };
  function renderTab() {
    $("#sideTitle").textContent = TAB_INFO[tab][0]; $("#sideSub").textContent = TAB_INFO[tab][1];
    $("#sideNum").textContent = "03 // " + TAB_INFO[tab][0];
    if (!S) return;
    const b = $("#tabBody");
    let h = "";
    if (tab === "today") {
      h += `<div class="sec-title">Alarms & reminders</div>`;
      h += S.reminders.length ? S.reminders.map((r) => `<div class="item"><div class="ic">${KIND_IC[r.kind] || "🔔"}</div>
        <div class="tx"><div class="t1">${esc(r.text)}</div><div class="t2">${esc(when(r.due))}${r.repeat !== "none" ? " · " + esc(r.repeat) : ""}${r.every_minutes ? " · every " + r.every_minutes + " min" : ""}</div></div>
        <button class="x" data-del-rem="${esc(r.id)}" aria-label="Cancel">✕</button></div>`).join("")
        : `<div class="tip">Nothing set. Try <b>“Set an alarm for 7 AM”</b> or <b>“Remind me every weekday at 9 to check mail”</b>.</div>`;
      h += `<div class="sec-title">Background jobs</div>`;
      h += S.jobs.length ? S.jobs.map((j) => `<div class="item"><div class="ic">${j.state === "running" ? "⟳" : j.state === "done" ? "✓" : "!"}</div>
        <div class="tx"><div class="t1">${esc(j.title)}</div><div class="t2">${esc(j.state)}${j.file ? " · saved to Research" : ""}</div></div></div>`).join("")
        : `<div class="tip">Hand off long work: <b>“Research the best laptops under 60k”</b> runs in the background while you keep talking.</div>`;
      if (S.watchlist.length) h += `<div class="sec-title">Watchlist</div><div class="tip">${S.watchlist.map(esc).join(" · ")} — ask “How's my watchlist?”</div>`;
      h += `<div class="sec-title">Your files</div><div class="tip">Documents, websites and research go to <b>${esc(S.output_dir)}</b></div>`;
    } else if (tab === "memory") {
      h += `<div class="sec-title">What I remember</div>`;
      h += S.memory.length ? S.memory.slice().reverse().map((m) => `<div class="item"><div class="ic">🧠</div><div class="tx"><div class="t1">${esc(m.fact)}</div><div class="t2">${esc(m.at)}</div></div>
        <button class="x" data-del-mem="${esc(m.id)}" aria-label="Forget">✕</button></div>`).join("")
        : `<div class="tip">Say <b>“Remember I like dark-roast coffee”</b>. I'll keep it across chats.</div>`;
      h += `<div class="sec-title">Lessons I learned</div>`;
      h += (S.lessons || []).slice().reverse().map((l) => `<div class="item"><div class="ic">💡</div><div class="tx"><div class="t1" title="${esc(l.lesson)}">${esc(l.lesson)}</div><div class="t2">${esc(l.at)}${l.source === "👎" ? " · from 👎" : ""}</div></div>
        <button class="x" data-del-lesson="${esc(l.id)}" aria-label="Remove lesson">✕</button></div>`).join("");
      h += `<div class="addrow"><input id="lessonIn" maxlength="280" placeholder="Teach a rule, e.g. Always call me Anku"><button class="run" id="lessonAdd">Teach</button></div>`;
      h += `<div class="tip">Correct me any time (<b>“Galat, next time YouTube pe chalana”</b>) or tap 👎 under a reply, and I'll remember the rule.</div>`;
      h += `<div class="sec-title">Second brain</div><div class="tip">Put Markdown notes in <b>${esc(S.output_dir)}/Brain</b>. I read <b>about-me.md</b> every chat and can search the rest.</div>`;
    } else if (tab === "routines") {
      const names = Object.keys(S.routines);
      h += `<div class="sec-title">Routines</div>`;
      h += names.length ? names.map((n) => `<div class="item"><div class="ic">⚡</div><div class="tx"><div class="t1">${esc(n)}</div>
        <div class="t2">${S.routines[n].map(esc).join(" → ")}</div></div>
        <button class="run" data-run="${esc(n)}">Run</button><button class="x" data-del-rt="${esc(n)}" aria-label="Delete">✕</button></div>`).join("")
        : "";
      h += `<div class="tip">Teach one: <b>“Save my morning routine: tell me the weather, read the news, play lofi on YouTube”</b>. Then say <b>“Run my morning routine”</b>, or schedule it: <b>“Run it every weekday at 8”</b>.</div>`;
      const sk = S.skills || [];
      h += `<div class="sec-title">Skills I learned</div>`;
      h += sk.map((k) => `<div class="item"><div class="ic">🎓</div><div class="tx"><div class="t1">${esc(k.name)}</div>
        <div class="t2" title="${esc(k.source)}">${esc(k.description || k.when || "")}${/^https?:/.test(k.source) ? " · from a link" : ""}</div></div>
        <button class="x" data-del-skill="${esc(k.slug)}" aria-label="Forget skill">✕</button></div>`).join("");
      h += `<div class="tip">Teach me: <b>“Seekho: study mode matlab lofi chalao aur 25 minute ka timer lagao”</b>, or give a link: <b>“Ye padh ke seekho: github.com/…”</b>. Skills are files in <b>${esc(S.output_dir)}/Skills</b> you can edit too.</div>`;
    } else {
      const names = Object.keys(S.contacts);
      h += `<div class="sec-title">People</div>`;
      h += names.length ? names.map((n) => `<div class="item"><div class="ic">👤</div><div class="tx"><div class="t1">${esc(n)}</div>
        <div class="t2">${esc(S.contacts[n].phone)}${S.contacts[n].aliases?.length ? " · " + S.contacts[n].aliases.map(esc).join(", ") : ""}</div></div>
        <button class="x" data-del-ct="${esc(n)}" aria-label="Delete">✕</button></div>`).join("") : "";
      h += `<div class="tip">${IS_MAC() ? "I also look in your Mac's Contacts app. " : ""}Add a nickname: <b>“Save Mom's number as 98xxxxxxxx, also called Mummy”</b>.</div>`;
    }
    const keep = {}, focus = document.activeElement?.id;   // re-rendering mustn't wipe what's being typed
    b.innerHTML = h;
    for (const [id, v] of Object.entries(keep)) { const el = $("#" + id); if (el) el.value = v; }
    if (focus && b.querySelector("#" + focus)) { const el = $("#" + focus); el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
  }
  $("#tabBody").addEventListener("click", async (e) => {
    const t = e.target.closest("button"); if (!t || t.dataset.c) return;   // data-c: the Calls tab handles it
    try {
      if (t.dataset.delRem) S = await api("/api/reminders/" + encodeURIComponent(t.dataset.delRem), { method: "DELETE" });
      if (t.dataset.delMem) S = await api("/api/memory/" + encodeURIComponent(t.dataset.delMem), { method: "DELETE" });
      if (t.dataset.delRt) S = await api("/api/routines/" + encodeURIComponent(t.dataset.delRt), { method: "DELETE" });
      if (t.dataset.delSkill) { S = await api("/api/skills/" + encodeURIComponent(t.dataset.delSkill), { method: "DELETE" }); toast("Skill forgotten (kept in Skills/.removed)"); }
      if (t.dataset.delCt) S = await api("/api/contacts/" + encodeURIComponent(t.dataset.delCt), { method: "DELETE" });
      if (t.dataset.delLesson) { await api("/api/lessons", { body: { delete: t.dataset.delLesson } }); await refresh(); }
      if (t.id === "lessonAdd") { await addLessonTyped(); return; }
      if (t.dataset.run) { await api("/api/routines/" + encodeURIComponent(t.dataset.run) + "/run", { method: "POST" }); toast("Running " + t.dataset.run); }
    } catch (err) { toast(err.message); }
    renderTab();
  });

  async function addLessonTyped() {
    const v = $("#lessonIn")?.value.trim(); if (!v) return;
    try { const r = await api("/api/lessons", { body: { lesson: v } }); toast(r.ok ? "Lesson saved" : "I already know that one"); await refresh(); }
    catch (e) { toast(e.message); }
  }
  $("#tabBody").addEventListener("keydown", (e) => { if (e.target.id === "lessonIn") { e.stopPropagation(); if (e.key === "Enter") addLessonTyped(); } });

  // ---------------------------------------------------------------- mute
  function paintUnc() { $("#uncPill").hidden = !S.settings.uncensored; document.body.classList.toggle("uncensored", !!S.settings.uncensored); }
  $("#uncPill").addEventListener("click", async () => { S = await api("/api/settings", { body: { uncensored: false } }); paintUnc(); toast("Uncensored mode off"); if (!$("#drawer").hidden) renderSettings(); });
  function paintMute() {
    const m = S ? !S.settings.speak_replies : false;
    $("#muteBtn").setAttribute("aria-pressed", String(m));
    $("#muteBtn").title = m ? `Unmute ${AI()}'s voice (M)` : `Mute ${AI()}'s voice (M)`;
    document.body.classList.toggle("muted", m);
    paintTele();
  }
  async function toggleMute() {
    if (!S) return;
    const mute = !!S.settings.speak_replies;
    if (mute) { stopSpeaking(); if (state === "speaking") setState(wakeOn ? "sleeping" : "idle"); }
    S.settings.speak_replies = !mute; paintMute();
    try { S = await api("/api/settings", { body: { speak_replies: !mute } }); } catch (e) { toast(e.message); }
    paintMute();
    toast(mute ? "Muted. Replies show as text only." : "Voice on");
  }
  $("#muteBtn").addEventListener("click", toggleMute);
  window.addEventListener("keydown", (e) => {
    if ((e.key === "m" || e.key === "M") && !e.metaKey && !e.ctrlKey && !e.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) toggleMute();
  });

  // ---------------------------------------------------------------- name, status strip, chat size, closing panels
  function paintName() {
    const n = AI();
    document.querySelectorAll(".ai-name").forEach((e) => (e.textContent = n));
    document.querySelectorAll(".ai-name-up").forEach((e) => (e.textContent = n.toUpperCase()));
    document.title = n;
    $("#askInput").placeholder = `Ask ${n}`;
    $("#wakeBtn").title = `Always listen for “${n}”`;
    const em = feed.querySelector(".empty"); if (em) emptyFeed();
  }
  function paintTele() {
    const on = (id, v, label) => { const e = $(id); e.classList.toggle("on", !!v); e.lastChild.textContent = label; };
    on("#teleNet", S?.online, S?.online ? "Online" : "Offline");
    on("#teleVoice", S ? S.settings.speak_replies : true, S && !S.settings.speak_replies ? "Muted" : "Voice");
    on("#teleWake", wakeOn && !micMuted, micMuted ? "Mic off" : wakeOn ? "Wake on" : "Wake off");
  }
  // ---- Gemini-style shell: collapsible sidebar, greeting screen until the chat starts
  // Auto-hide (default): the sidebar is a slim rail that slides open while the mouse is on it,
  // and the top bar's extras fade out when you leave the screen alone. The menu button pins the sidebar open.
  let screenAutoHide = localStorage.getItem("zoro_autohide") !== "0";
  // ---- themes (themes.js): animated backgrounds ported from React Bits
  const THEME_NAMES = { classic: "Classic glow", aurora: "Aurora", galaxy: "Galaxy", liquid: "Liquid (Iridescence)",
                       tunnel: "Light Tunnel ⚡ motion", lightning: "Lightning ⚡ motion", rays: "Light Rays", molten: "Molten Metal" };
  let themeName = localStorage.getItem("zoro_theme") || "aurora";
  function applyTheme(name, say) {
    const ok = window.setZoroTheme ? window.setZoroTheme(name) : false;
    themeName = ok ? name : "classic";
    localStorage.setItem("zoro_theme", themeName);
    if (say) toast(ok ? "Theme: " + (THEME_NAMES[themeName] || themeName) : "This browser can't show animated themes, so Classic is on");
  }
  applyTheme(themeName);
  // the hologram can be switched off (Settings → Display); it stops drawing too, to save battery
  let holoOn = localStorage.getItem("zoro_holo") !== "0";
  function setHolo3d(on) { holoOn = on; localStorage.setItem("zoro_holo", on ? "1" : "0"); document.body.classList.toggle("no-holo", !on); }
  setHolo3d(holoOn);
  function setSidebar(pinned) {
    document.body.classList.toggle("sb-auto", !pinned);
    document.body.classList.remove("sb-collapsed");
    localStorage.setItem("zoro_sb_pinned", pinned ? "1" : "0");
    $("#sbToggle").title = pinned ? "Auto-hide the menu" : "Keep the menu open";
  }
  setSidebar(!screenAutoHide || localStorage.getItem("zoro_sb_pinned") === "1");
  $("#sbToggle").addEventListener("click", () => {
    if (window.innerWidth <= 900) { document.body.classList.remove("sb-open"); return; }
    setSidebar(document.body.classList.contains("sb-auto"));
  });
  let idleT = null;
  function wake() {
    document.body.classList.remove("idle");
    clearTimeout(idleT);
    if (screenAutoHide) idleT = setTimeout(() => { if (!document.querySelector(".sidebar:hover, .topbar:hover, .call-pop:not([hidden])")) document.body.classList.add("idle"); else wake(); }, 8000);
  }
  ["pointermove", "pointerdown", "keydown", "wheel"].forEach((ev) => addEventListener(ev, wake, { passive: true }));
  wake();
  function setAutoHide(on) {
    screenAutoHide = on; localStorage.setItem("zoro_autohide", on ? "1" : "0");
    setSidebar(!on); wake();
  }
  $("#sbOpen").addEventListener("click", () => document.body.classList.add("sb-open"));
  $("#sbScrim").addEventListener("click", () => document.body.classList.remove("sb-open"));
  // the hologram sits big above the greeting, then shrinks next to the input once you chat
  let chatClosed = false;
  function placeOrb() {
    const msgs = feed.querySelectorAll(".msg.me, .msg.bot").length;
    const has = !!feed.querySelector(".msg, .act");
    const chatting = has && !chatClosed;
    document.body.classList.toggle("chatting", chatting);
    document.body.classList.toggle("chat-closed", has && chatClosed);
    $("#openChatBtn").hidden = !(has && chatClosed);
    $("#openChatCount").textContent = msgs ? msgs : "";
    const home = chatting && !document.body.classList.contains("face") ? $("#miniOrb") : $("#heroOrb");
    if ($("#orbWrap").parentElement !== home) home.appendChild($("#orbWrap"));
  }
  new MutationObserver(placeOrb).observe(feed, { childList: true });
  function setChatClosed(on) { chatClosed = on; placeOrb(); if (!on) scrollFeed(); }
  function openChat() { setChatClosed(false); }
  $("#closeChatBtn").addEventListener("click", () => setChatClosed(true));
  $("#openChatBtn").addEventListener("click", () => setChatClosed(false));
  // tapping the hologram closes settings and the mobile menu
  $("#orbWrap").addEventListener("click", () => { $("#drawer").hidden = true; document.body.classList.remove("sb-open"); });
  // clicking anywhere outside the settings panel closes it
  document.addEventListener("pointerdown", (e) => {
    const d = $("#drawer");
    if (d.hidden || d.contains(e.target) || $("#settingsBtn").contains(e.target)) return;
    if (e.target.closest(".overlay")) return;
    d.hidden = true;
  }, true);

  // ---------------------------------------------------------------- clock, greeting and glance card
  function paintClock() {
    const d = new Date(), h = d.getHours();
    const hm = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).split(" ");
    $("#clockTime").textContent = hm[0]; $("#clockAmPm").textContent = hm[1] || "";
    const date = d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
    $("#clockDate").textContent = date; $("#dateLine").textContent = date;
    const name = S?.settings.user_name || "";
    const part = h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
    $("#greetTitle").textContent = (name ? "Hello, " + name : part);
    $("#avatar").textContent = (name || "You").trim()[0].toUpperCase();
    $("#avatar").title = name || "You";
  }
  setInterval(paintClock, 1000 * 15); paintClock();
  const WX = (c, day) => c === 0 ? (day ? "☀️" : "🌙") : c <= 2 ? (day ? "🌤️" : "☁️") : c === 3 ? "☁️" : c <= 48 ? "🌫️"
    : c <= 67 || (c >= 80 && c <= 82) ? "🌧️" : c <= 77 || c === 85 || c === 86 ? "❄️" : "⛈️";
  async function glance() {
    let g; try { g = await api("/api/glance"); } catch (e) { return; }
    const w = g.weather, b = g.battery;
    $("#weatherChip").hidden = !w;
    if (w) $("#weatherChip").innerHTML = `<span class="gi">${WX(w.code, w.day)}</span><span><b>${w.temp}°</b> ${esc(w.text)}<small>${esc(w.city)} · ${w.lo}°–${w.hi}°</small></span>`;
    $("#batteryChip").hidden = !b;
    if (b) $("#batteryChip").innerHTML = `<span class="batt${b.pct <= 20 && !b.charging ? " low" : ""}"><i style="width:${b.pct}%"></i></span><span><b>${b.pct}%</b> ${b.charging ? "Charging" : "Battery"}<small>${b.charging ? "Plugged in" : b.pct <= 20 ? "Plug in soon" : "On battery"}</small></span>`;
  }
  glance(); setInterval(glance, 5 * 60 * 1000);

  // ---------------------------------------------------------------- chips
  const CHIPS = [
    "What's today's news?", "Play some Arijit Singh", "Set an alarm for 7 AM", "मौसम कैसा है?",
    "Look at my screen", "Mera morning routine chalao",
  ];
  $("#chips").innerHTML = CHIPS.map((c) => `<button class="chip">${esc(c)}</button>`).join("");
  $("#chips").addEventListener("mousedown", (e) => e.preventDefault());   // keep the input focused, or the chips vanish before the click
  $("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) { $("#askInput").blur(); ask(c.textContent, false); } });

  // ---------------------------------------------------------------- settings drawer
  function sw(key, label, note, warn) {
    const on = S.settings[key];
    return `<div class="row"><div class="l"><b>${label}</b><small class="${warn ? "danger-note" : ""}">${note}</small></div>
      <label class="switch"><input type="checkbox" data-set="${key}" ${on ? "checked" : ""} aria-label="${esc(label)}"><span></span></label></div>`;
  }
  // Voice: two sections. Real voices (Gemini, human-like, online) and Offline voices (this Mac, always work).
  let voiceView = null;
  const vMode = () => (voicePrefs.mode === "offline" ? "offline" : "real");
  const studioPreset = (id) => (S?.studio_voices || []).find((v) => v.id === id);
  function realStatus() {
    const st = S.studio_status || {};
    if (!(S.studio_voices || []).some((v) => v.provider === "gemini")) return "Needs a Gemini key (GEMINI_API_KEY in backend/.env). Until then the offline voice is used.";
    if (Date.now() < downUntil("gemini")) return `The last request failed, so the offline stand-in is speaking for the next ${Math.ceil((downUntil("gemini") - Date.now()) / 60000)} min.`;
    if (!st.ready) {
      const secs = Math.min(...Object.values(st.resting || {}).concat([86400])), h = Math.floor(secs / 3600), m = Math.ceil((secs % 3600) / 60);
      return `Today's free limit is used up, so each voice's offline stand-in is speaking. Back in about ${h ? h + " h " : ""}${m} min.`;
    }
    return "Ready · streams from Gemini, starts in about a second. Free tier: about 10 replies a day per model, then an offline stand-in takes over.";
  }
  const vcard = (v, mode, cur) => `<div class="vcard ${mode === "real" && v.id === cur ? "on" : ""}" data-real="${esc(v.id)}" role="button" tabindex="0" aria-pressed="${mode === "real" && v.id === cur}">
      <span><b>${esc(v.name)}</b><small>${esc(v.desc)}</small></span>
      <button type="button" class="vplay" data-test-real="${esc(v.id)}" title="Test ${esc(v.name)}" aria-label="Test ${esc(v.name)}">▶</button></div>`;
  function azureBlock(mode, cur, st) {
    const az = S.azure || {};
    const list = st.filter((v) => v.provider === "azure");
    if (az.configured && list.length) return `<div class="vstatus">Connected (${esc(az.region)}). Unlimited within Azure's free monthly allowance. <button class="linkbtn" id="azOff">Disconnect</button></div>
      <div class="vcards">${list.map((v) => vcard(v, mode, cur)).join("")}</div>`;
    return `<div class="vstatus ${az.error ? "warn" : ""}">${az.error ? esc(az.error) + "<br>" : ""}To connect: sign in at portal.azure.com (free account) → Create a resource → <b>Speech</b> → pricing tier <b>Free F0</b>, region <b>Central India</b> → open it → <b>Keys and Endpoint</b> → copy <b>KEY 1</b> and paste it here. The key is checked with Azure, then saved only in backend/.env on this ${MACHINE()}.</div>
      <div class="azform"><input type="password" id="azKey" placeholder="Azure Speech key" autocomplete="off" spellcheck="false">
        <select id="azRegion">${["centralindia", "southindia", "westindia", "eastus", "westeurope", "southeastasia"].map((r) => `<option ${r === (az.region || "centralindia") ? "selected" : ""}>${r}</option>`).join("")}</select>
        <button class="btn primary" id="azConnect">Connect</button></div>`;
  }
  function nvidiaBlock() {
    const o = S.nvidia || {};
    if (o.configured) return `<div class="row"><div class="l"><b>NVIDIA</b><small>Connected · ${esc(o.model)}${o.error ? " — " + esc(o.error) : ""}. Free credits from build.nvidia.com; in Auto it answers after Gemini, before paid ChatGPT.</small></div>
        <button class="btn" id="nvOff">Disconnect</button></div>`;
    return `<div class="row col"><div class="l"><b>NVIDIA (free credits)</b><small>Sign in at build.nvidia.com, open any model and press “Get API Key”, then paste it here (it starts with nvapi-). It's checked with NVIDIA, then saved only in backend/.env on this ${MACHINE()}.</small></div>
        <div class="azform"><input type="password" id="nvKey" placeholder="NVIDIA key (nvapi-...)" autocomplete="off" spellcheck="false"><button class="btn primary" id="nvConnect">Connect</button></div></div>`;
  }
  function openaiBlock() {
    const o = S.openai || {};
    if (o.configured) return `<div class="row"><div class="l"><b>ChatGPT</b><small>Connected · ${esc(o.model)}${o.error ? " — " + esc(o.error) : ""}. Paid per use from your OpenAI credit; check usage at platform.openai.com.</small></div>
        <button class="btn" id="oaOff">Disconnect</button></div>`;
    return `<div class="row col"><div class="l"><b>ChatGPT (OpenAI)</b><small>Paid: add at least $5 credit at platform.openai.com → Settings → Billing, then API keys → “Create new secret key” and paste it here. It's checked with OpenAI, then saved only in backend/.env on this ${MACHINE()}.</small></div>
        <div class="azform"><input type="password" id="oaKey" placeholder="OpenAI key (sk-...)" autocomplete="off" spellcheck="false"><button class="btn primary" id="oaConnect">Connect</button></div></div>`;
  }
  function sarvamUsage(u) {
    const n = (x) => Number(x || 0).toLocaleString("en-IN");
    const replies = Math.floor((u.chars_left || 0) / 200);
    const low = (u.left || 0) < 10;
    return `<div class="vusage ${low ? "warn" : ""}">
        <div><b>₹${Number(u.left || 0).toFixed(2)}</b><small>credit left (estimate)</small></div>
        <div><b>~${n(replies)}</b><small>replies left</small></div>
        <div><b>${n(u.month_chars)}</b><small>characters this month · ₹${Number(u.month_cost || 0).toFixed(2)}</small></div>
      </div>
      <div class="vbal"><small>Counting from ₹${Number(u.balance_start ?? 100).toFixed(2)} at ₹${u.price_per_1k || 2} per 1,000 characters (before GST). Added credit, or the dashboard shows a different balance? Enter it:</small>
        <span><input type="number" id="svBal" min="0" step="1" placeholder="₹ balance"><button class="btn" id="svBalSet">Set</button></span></div>`;
  }
  function sarvamBlock(mode, cur, st) {
    const sv = S.sarvam || {};
    const list = st.filter((v) => v.provider === "sarvam");
    if (sv.configured && list.length) return `<div class="vstatus ${sv.error ? "warn" : ""}">${sv.error ? esc(sv.error) : "Connected. Uses your Sarvam credit; repeated lines are cached so they cost nothing."} <button class="linkbtn" id="svOff">Disconnect</button></div>
      ${sarvamUsage(sv.usage || {})}
      <div class="vcards">${list.map((v) => vcard(v, mode, cur)).join("")}</div>`;
    return `<div class="vstatus">To connect: sign up at dashboard.sarvam.ai (free ₹100 credit) → <b>API Keys</b> → create a key and paste it here. It's checked with one tiny request, then saved only in backend/.env on this ${MACHINE()}.</div>
      <div class="azform sv"><input type="password" id="svKey" placeholder="Sarvam API key" autocomplete="off" spellcheck="false"><button class="btn primary" id="svConnect">Connect</button></div>`;
  }
  function voiceSection() {
    const mode = vMode(), view = voiceView || mode, cur = voicePrefs.real || "gem:arjun", st = S.studio_voices || [];
    const tab = (id, title, sub) => `<button type="button" role="tab" class="vtab" data-vtab="${id}" aria-selected="${view === id}"><b>${title}${mode === id ? ' <i class="vactive">Active</i>' : ""}</b><small>${sub}</small></button>`;
    const groups = [...new Set(st.map((v) => v.group))];
    const real = `<div class="vpanel" ${view === "real" ? "" : "hidden"}>
        <div class="vprov">Gemini studio voices</div>
        <div class="vstatus ${S.studio_status?.ready && Date.now() >= downUntil("gemini") ? "" : "warn"}">${esc(realStatus())}</div>
        ${groups.filter((g) => st.some((v) => v.group === g && v.provider === "gemini")).map((g) => `<div class="vgroup">${esc(g)}</div><div class="vcards">` + st.filter((v) => v.group === g).map((v) => vcard(v, mode, cur)).join("") + `</div>`).join("")}
        <div class="vprov">Sarvam Bulbul voices <small>made for Hinglish · ₹100 free credit on sign-up, then about ₹2 per 1,000 characters</small></div>
        ${sarvamBlock(mode, cur, st)}
        <div class="vprov">Azure Indian voices <small>free · about 500,000 characters a month · great at Hinglish</small></div>
        ${azureBlock(mode, cur, st)}
        ${mode !== "real" ? `<button class="btn primary vuse" id="useReal">Use real voice</button>` : ""}
      </div>`;
    const offline = `<div class="vpanel" ${view === "offline" ? "" : "hidden"}>
        <div class="vstatus">Runs on this ${MACHINE()} with no internet and no limits. (When a real voice is unavailable, it uses its own matching offline stand-in instead.)</div>
        ${CHAR_VOICES.filter((c) => (S.neural_voices || []).some((v) => v.id === c.id)).map((c) => `<div class="row"><div class="l"><b>${c.name}</b><small>${c.desc}${(voicePrefs.en || "") === "hd:" + c.id ? " · <b>in use</b>" : ""}.</small></div>
          <span class="voice-pick"><button class="btn" data-hear-char="${c.id}">Hear</button><button class="btn primary" data-use-char="${c.id}">Use it</button></span></div>`).join("")}
        <div class="row"><div class="l"><b>English voice</b><small>Default is Kiyara Premium.</small></div>
          <span class="voice-pick"><select id="voiceEn">${voiceOptions("en")}</select><button class="btn" data-test="en">Test</button></span></div>
        <div class="row"><div class="l"><b>Hindi voice</b><small>Used when the reply is in Hindi.</small></div>
          <span class="voice-pick"><select id="voiceHi">${voiceOptions("hi")}</select><button class="btn" data-test="hi">Test</button></span></div>
        <div class="row"><div class="l"><b>Voice engine</b><small>For browser voices: the browser, or the system's own voices if the browser has none.</small></div>
          <select id="ttsSel"><option value="browser">Browser</option><option value="mac">System voice</option></select></div>
        <div class="row"><div class="l"><b>Pitch</b><small id="pitchNote">${voicePrefs.pitch ? voicePrefs.pitch.toFixed(2) : "Persona default"} · browser voices only</small></div>
          <input type="range" id="voicePitch" min="0.4" max="1.6" step="0.05" value="${voicePrefs.pitch || 1}"></div>
        ${mode !== "offline" ? `<button class="btn primary vuse" id="useOffline">Use offline voices</button>` : ""}
      </div>`;
    return `<div class="vtabs" role="tablist">${tab("real", "Real voices", "Human-like · online")}${tab("offline", "Offline voices", `On this ${MACHINE()} · always work`)}</div>
      ${real}${offline}
      <div class="row"><div class="l"><b>Speed</b><small id="rateNote">${voicePrefs.rate ? voicePrefs.rate.toFixed(2) + "×" : "Normal"}</small></div>
        <input type="range" id="voiceRate" min="0.6" max="1.6" step="0.05" value="${voicePrefs.rate || 1}"></div>
      <div class="row"><div class="l"><b>Reset voice</b><small>Back to the defaults: Kokoro Heart (offline, active), Arjun saved as the real voice, normal speed.</small></div>
        <button class="btn" id="voiceReset">Reset</button></div>`;
  }
  const SD_STATE = { working: ["⟳", "Working"], ready: ["✨", "Ready for review"], applied: ["✓", "Applied"], failed: ["!", "Failed"],
                     discarded: ["✕", "Discarded"], undone: ["↺", "Undone"] };
  function selfdevBlock() {
    const list = (S.selfdev || []).slice().reverse();
    const last = S.selfdev_last;
    const canUndo = last && last.id && !last.undone;
    return `<div class="sec-title">Self-improve</div>
      <div class="row col"><div class="l"><b>Teach ${esc(AI())} a new skill</b><small>Describe a feature or a fix. ${esc(AI())} writes it in a separate copy of its own code (with OpenCode), tests it, and shows you every change here. Nothing changes until you press Apply, and you can undo it.</small></div>
        ${S.selfdev_blocked ? `<div class="vstatus warn">Not available: ${esc(S.selfdev_blocked)}</div>`
          : `<div class="azform"><input id="sdReq" maxlength="2000" placeholder="e.g. Add a tool that tells a short Hindi joke"><button class="btn" id="sdStart">Start</button></div>`}</div>
      ${last?.rolled_back ? `<div class="vstatus warn">The last update wouldn't start, so it was undone automatically.</div>` : ""}
      ${list.map((p) => `<div class="item sd ${p.state}"><div class="ic">${SD_STATE[p.state]?.[0] || "•"}</div><div class="tx"><div class="t1" title="${esc(p.request)}">${esc(p.request)}</div>
        <div class="t2" title="${esc(p.note || "")}">${esc(SD_STATE[p.state]?.[1] || p.state)}${p.note ? " · " + esc(p.note) : ""}</div></div>
        ${p.state === "ready" ? `<button class="run" data-sd-review="${esc(p.id)}">Review</button><button class="x" data-sd-discard="${esc(p.id)}" aria-label="Discard">✕</button>` : ""}</div>`).join("")}
      ${canUndo ? `<div class="row"><div class="l"><b>Undo last update</b><small>Go back to the code from before “${esc(((S.selfdev || []).find((p) => p.id === last.id)?.request || "the last change").slice(0, 60))}”.</small></div><button class="btn" id="sdUndo">Undo</button></div>` : ""}`;
  }
  async function reviewSelfdev(id) {
    let p;
    try { p = await api("/api/selfdev/" + encodeURIComponent(id)); } catch (e) { toast(e.message); return; }
    const lines = (p.diff || "").split("\n").map((l) => `<span class="${/^\+(?!\+\+)/.test(l) ? "add" : /^-(?!--)/.test(l) ? "del" : /^(diff|@@|\+\+\+|---)/.test(l) ? "hd" : ""}">${esc(l)}</span>`).join("\n");
    const ov = document.createElement("div");
    ov.className = "overlay"; ov.id = "sdReview";
    ov.innerHTML = `<div class="dialog sdbox" role="dialog" aria-label="Review self-improvement">
      <div class="dialog-kicker">${esc(AI())} wants to change its own code</div>
      <div class="dialog-text">${esc(p.request)}</div>
      <div class="dialog-sub">${esc(p.note || "")}</div>
      <div class="sdstat">${esc(p.stat || "")}${p.model ? " · written by " + esc(p.model) : ""} · tests passed</div>
      <pre class="diff">${lines}</pre>
      <div class="dialog-actions"><button class="btn ghost" data-sd-close>Close</button><button class="btn ghost" data-sd-discard="${esc(id)}">Discard</button><button class="btn primary" data-sd-apply="${esc(id)}">Apply &amp; restart</button></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest("[data-sd-close]")) ov.remove(); else selfdevClick(e); });
  }
  async function selfdevClick(e) {
    const t = e.target.closest("button"); if (!t) return false;
    try {
      if (t.id === "sdStart") {
        const req = $("#sdReq").value.trim(); if (!req) { toast("Describe what to add or fix first"); return true; }
        await api("/api/selfdev", { body: { action: "start", request: req } });
        toast("Working on it in the background. I'll tell you when it's ready to review."); await refresh(); renderSettings(); return true;
      }
      if (t.dataset.sdReview) { reviewSelfdev(t.dataset.sdReview); return true; }
      if (t.dataset.sdDiscard) { await api("/api/selfdev", { body: { action: "discard", id: t.dataset.sdDiscard } }); $("#sdReview")?.remove(); toast("Discarded"); await refresh(); renderSettings(); return true; }
      if (t.dataset.sdApply) { t.disabled = true; await api("/api/selfdev", { body: { action: "apply", id: t.dataset.sdApply } }); $("#sdReview")?.remove(); showRestarting("Applying the update and restarting…"); return true; }
      if (t.id === "sdUndo") { if (!confirm("Undo the last update to " + AI() + "'s code and restart?")) return true; await api("/api/selfdev", { body: { action: "undo" } }); showRestarting("Undoing the update and restarting…"); return true; }
    } catch (err) { t.disabled = false; toast(err.message); return true; }
    return false;
  }
  let restarting = false;
  function showRestarting(msg) {
    if (restarting) return; restarting = true;
    const ov = document.createElement("div");
    ov.className = "overlay"; ov.innerHTML = `<div class="dialog" role="alertdialog"><div class="dialog-kicker">${esc(AI())}</div><div class="dialog-text">${esc(msg || "Restarting…")}</div><div class="dialog-sub">The page reloads by itself in a few seconds.</div></div>`;
    document.body.appendChild(ov);
    const started = Date.now();
    const poll = async () => {
      if (Date.now() - started > 120000) { ov.querySelector(".dialog-sub").textContent = "This is taking long. Check the terminal where Zoro runs, then reload."; return; }
      try { const r = await fetch("/", { cache: "no-store" }); const html = await r.text(); if (r.ok && !html.includes(TOKEN)) { location.reload(); return; } } catch (e) { /* still restarting */ }
      setTimeout(poll, 1000);
    };
    setTimeout(poll, 2500);
  }

  function renderSettings() {
    if (!S) { $("#drawerBody").innerHTML = `<div class="vstatus">Loading settings…</div>`; return; }   // refresh() re-renders once state arrives
    if (S.voice_usage) { voiceUsage = S.voice_usage; paintVoiceMeter(); }   // fresh numbers after connect / set balance
    const s = S.settings;
    $("#drawerBody").innerHTML = `
      <div class="sec-title">Display</div>
      <div class="row"><div class="l"><b>Theme</b><small>The animated background. Colours follow the personality (Companion, Professional, Venom).</small></div>
        <select id="themeSel">${(window.ZORO_THEMES || ["classic"]).map((t) => `<option value="${t}" ${t === themeName ? "selected" : ""}>${THEME_NAMES[t] || t}</option>`).join("")}</select></div>
      <div class="row"><div class="l"><b>Auto-hide</b><small>The menu opens when you point at it, and the top bar fades when you leave the screen alone.</small></div>
        <label class="switch"><input type="checkbox" id="autoHideSw" ${screenAutoHide ? "checked" : ""} aria-label="Auto-hide"><span></span></label></div>
      <div class="row"><div class="l"><b>Hologram</b><small>Show the animated hologram. Turn it off for a cleaner screen with just the theme.</small></div>
        <label class="switch"><input type="checkbox" id="holoSw" ${holoOn ? "checked" : ""} aria-label="Hologram"><span></span></label></div>
      <div class="sec-title">Abilities</div>
      ${sw("allow_screen_control", "Screen control", "Lets " + AI() + " click, type and scroll in other apps. Needs Accessibility permission.")}
      ${sw("allow_shell", "Terminal commands", "Lets " + AI() + " run commands. It still asks before every one.", true)}
      <div class="sec-title">Voice</div>
      ${sw("speak_replies", "Speak replies", "Read answers out loud.")}
      ${sw("voice_interrupt", "Interrupt by voice", "Start talking and " + AI() + " stops to listen. Turn off if it keeps hearing itself.")}
      ${voiceSection()}
      <div class="sec-title">Brain</div>
      <div class="row"><div class="l"><b>Which brain</b><small>Auto uses Claude, then Gemini, then ChatGPT, when online; offline it uses the local model on this laptop. Local keeps everything offline and private.</small></div>
        <select data-set-sel="brain"><option value="auto">Auto</option><option value="claude">Claude (online)</option><option value="gemini">Gemini (online)</option><option value="nvidia" ${S.nvidia?.configured ? "" : "disabled"}>NVIDIA (free credits)</option><option value="openai" ${S.openai?.configured ? "" : "disabled"}>ChatGPT (paid)</option><option value="local">Local only (offline)</option></select></div>
      ${nvidiaBlock()}
      ${openaiBlock()}
      <div class="row"><div class="l"><b>Thinking effort</b><small>Low is fastest for voice. Higher is smarter but slower.</small></div>
        <select data-set-sel="effort"><option>low</option><option>medium</option><option>high</option></select></div>
      ${sw("uncensored", "Uncensored mode (18+)", "No filter: swearing, dark humour, roasts, blunt opinions and adult topics, with no lectures or disclaimers. Claude and Gemini keep their own built-in limits. " +
        (S.local.uncensored_ready ? "Offline it uses " + esc(S.local.uncensored_model) + ", an uncensored local model." : "For fully unfiltered offline replies, install an uncensored local model: <b>ollama pull " + esc(S.local.uncensored_model || "dolphin3") + "</b>"), true)}
      ${selfdevBlock()}
      <div class="sec-title">Identity</div>
      <div class="row"><div class="l"><b>Assistant name</b><small>What the assistant is called. Just saying the name wakes it (“Hey” is optional; “Zoro” always works).</small></div>
        <input type="text" data-set-text="ai_name" maxlength="24" value="${esc(AI())}" placeholder="Zoro"></div>
      <div class="row"><div class="l"><b>Name in Hindi</b><small>Optional Devanagari spelling, so the Hindi wake word and voice get it right.</small></div>
        <input type="text" data-set-text="ai_name_hi" maxlength="24" value="${esc(s.ai_name_hi || "")}" placeholder="${esc(AI_HI())}"></div>
      <div class="row"><div class="l"><b>Your name</b><small>How ${esc(AI())} greets you.</small></div>
        <input type="text" data-set-text="user_name" value="${esc(s.user_name || "")}" placeholder="e.g. Aryan"></div>
      <div class="row"><div class="l"><b>Home city</b><small>For weather and “near me”.</small></div>
        <input type="text" data-set-text="city" value="${esc(s.city || "")}" placeholder="e.g. Lucknow"></div>
      <div class="row"><div class="l"><b>Status</b><small>Claude: ${S.brain.available ? "connected (" + esc(S.brain.model) + ")" : "not set up — run <b>ant auth login</b> or set ANTHROPIC_API_KEY"}<br>
        Gemini: ${S.gemini.configured ? esc(S.gemini.model) + (S.gemini.available ? " ready" : " — " + esc(S.gemini.error)) : "no key — add GEMINI_API_KEY to backend/.env"}<br>
        NVIDIA: ${S.nvidia?.configured ? esc(S.nvidia.model) + (S.nvidia.available ? " ready" : " — " + esc(S.nvidia.error)) : "no key — add it above"}<br>
        ChatGPT: ${S.openai?.configured ? esc(S.openai.model) + (S.openai.available ? " ready" : " — " + esc(S.openai.error)) : "no key — add it above"}<br>
        Local AI: ${S.local.available ? esc(S.local.model) + " ready" + (S.local.vision ? " · vision " + esc(S.local.vision) : " · no vision model") : "not ready — install Ollama and run <b>ollama pull " + esc(S.local.model) + "</b>"}<br>
        Speech: Whisper ${esc(S.whisper)} ${S.stt_ready ? "ready" : "loading (first run downloads it)"} · Smart home ${S.smart_home ? "connected" : "not set up"}</small></div></div>
      <div class="row"><div class="l"><b>Fresh start</b><small>Forget this conversation (memories stay).</small></div><button class="btn" id="resetBtn">New chat</button></div>
      ${IS_MAC() ? `<div class="sec-title">macOS permissions</div>
      <div class="tip">System Settings → Privacy &amp; Security, then allow the app you started ${esc(AI())} from (Terminal or VS Code):
        <b>Microphone</b> (in the browser), <b>Screen Recording</b> (to see the screen), <b>Accessibility</b> (to click and type),
        <b>Automation</b> (WhatsApp, Messages, Mail, Calendar), <b>Contacts</b>, and <b>Full Disk Access</b> only if you want notifications read aloud.</div>` : ""}`;
    $("#ttsSel").value = ttsEngine;
    $("#drawerBody").querySelector('[data-set-sel="effort"]').value = s.effort;
    $("#drawerBody").querySelector('[data-set-sel="brain"]').value = s.brain;
  }
  $("#settingsBtn").addEventListener("click", () => { $("#drawer").hidden = false; renderSettings(); });
  $("#drawerClose").addEventListener("click", () => ($("#drawer").hidden = true));
  $("#drawerBody").addEventListener("input", (e) => {
    if (e.target.id === "voiceRate") { voicePrefs.rate = +e.target.value; $("#rateNote").textContent = voicePrefs.rate.toFixed(2) + "×"; }
    if (e.target.id === "voicePitch") { voicePrefs.pitch = +e.target.value; $("#pitchNote").textContent = voicePrefs.pitch.toFixed(2); }
  });
  $("#drawerBody").addEventListener("change", async (e) => {
    const t = e.target;
    if (t.id === "azKey" || t.id === "azRegion" || t.id === "oaKey" || t.id === "svKey" || t.id === "svBal" || t.id === "sdReq") return;
    if (t.id === "themeSel") { applyTheme(t.value, true); return; }
    if (t.id === "holoSw") { setHolo3d(t.checked); toast(t.checked ? "Hologram on" : "Hologram off"); return; }
    if (t.id === "autoHideSw") { setAutoHide(t.checked); toast(t.checked ? "Auto-hide on" : "Auto-hide off"); return; }
    if (t.id === "ttsSel") { ttsEngine = t.value; localStorage.setItem("altron_tts", ttsEngine); return; }
    if (t.id === "voiceEn" || t.id === "voiceHi") {
      voicePrefs[t.id === "voiceEn" ? "en" : "hi"] = t.value; voicePrefs.mode = "offline"; saveVoicePrefs();
      renderSettings(); toast("Offline voice saved and active"); return;
    }
    if (t.id === "voiceRate" || t.id === "voicePitch") { saveVoicePrefs(); toast("Saved"); return; }
    const changes = {};
    if (t.dataset.set) changes[t.dataset.set] = t.checked;
    if (t.dataset.setSel) changes[t.dataset.setSel] = t.value;
    if (t.dataset.setText) changes[t.dataset.setText] = t.value.trim();
    S = await api("/api/settings", { body: changes });
    if (changes.speak_replies === false) stopSpeaking();
    paintMute(); paintName(); paintUnc();
    if (changes.ai_name !== undefined) { renderSettings(); setState(state); }
    toast("Saved");
  });
  $("#drawerBody").addEventListener("click", async (e) => {
    if (e.target.closest("#sdStart, [data-sd-review], [data-sd-discard], #sdUndo")) { selfdevClick(e); return; }
    const vt = e.target.closest("[data-vtab]");
    if (vt) { voiceView = vt.dataset.vtab; renderSettings(); return; }
    const tr = e.target.closest("[data-test-real]");
    if (tr) {
      stopSpeaking();
      const pr = studioPreset(tr.dataset.testReal);
      if (pr) { const line = /Hinglish/.test(pr.group + pr.desc) ? `Hey, main ${AI()} hoon! Bolo yaar, aaj kya plan hai?` : `Hi, I'm ${AI()}. This is how I sound.`; enqueue((gen) => studioUtter(line, pr, voicePrefs.rate || 1, gen)); }
      return;
    }
    const card = e.target.closest("[data-real]");
    if (card) { await chooseReal(card.dataset.real); return; }
    if (e.target.id === "azConnect") {
      const k = $("#azKey").value.trim(); if (!k) { toast("Paste the Azure key first"); return; }
      e.target.disabled = true; e.target.textContent = "Checking…";
      try { S = await api("/api/azure", { body: { key: k, region: $("#azRegion").value } }); toast(`Azure connected · ${(S.azure || {}).voices || 0} Indian voices`); }
      catch (err) { toast(err.message, 5000); }
      renderSettings(); return;
    }
    if (e.target.id === "svConnect") {
      const k = $("#svKey").value.trim(); if (!k) { toast("Paste the Sarvam key first"); return; }
      e.target.disabled = true; e.target.textContent = "Checking…";
      try { S = await api("/api/sarvam", { body: { key: k } }); toast("Sarvam connected · pick a voice below"); }
      catch (err) { toast(err.message, 5000); }
      renderSettings(); return;
    }
    if (e.target.id === "svBalSet") {
      const v = parseFloat($("#svBal").value); if (!(v >= 0)) { toast("Enter the balance in rupees"); return; }
      try { S = await api("/api/sarvam", { body: { balance: v } }); toast("Sarvam balance set to ₹" + v.toFixed(2)); } catch (err) { toast(err.message); }
      renderSettings(); return;
    }
    if (e.target.id === "svOff") { S = await api("/api/sarvam", { body: { disconnect: true } }); if ((voicePrefs.real || "").startsWith("sv:")) { voicePrefs.real = "gem:arjun"; saveVoicePrefs(); } renderSettings(); toast("Sarvam disconnected"); return; }
    if (e.target.id === "oaConnect") {
      const k = $("#oaKey").value.trim(); if (!k) { toast("Paste the OpenAI key first"); return; }
      e.target.disabled = true; e.target.textContent = "Checking…";
      try { S = await api("/api/openai", { body: { key: k } }); toast(`ChatGPT connected · ${S.openai.model} · now the brain`); refresh(); }
      catch (err) { toast(err.message, 5000); }
      renderSettings(); return;
    }
    if (e.target.id === "nvConnect") {
      const k = $("#nvKey").value.trim(); if (!k) { toast("Paste the NVIDIA key first"); return; }
      e.target.disabled = true; e.target.textContent = "Checking…";
      try { S = await api("/api/nvidia", { body: { key: k } }); toast(`NVIDIA connected · ${S.nvidia.model}`); refresh(); }
      catch (err) { toast(err.message, 5000); }
      renderSettings(); return;
    }
    if (e.target.id === "nvOff") { S = await api("/api/nvidia", { body: { disconnect: true } }); toast("NVIDIA disconnected"); refresh(); renderSettings(); return; }
    if (e.target.id === "oaOff") { S = await api("/api/openai", { body: { disconnect: true } }); toast("ChatGPT disconnected"); refresh(); renderSettings(); return; }
    if (e.target.id === "azOff") { S = await api("/api/azure", { body: { disconnect: true } }); if ((voicePrefs.real || "").startsWith("az:")) { voicePrefs.real = "gem:arjun"; saveVoicePrefs(); } renderSettings(); toast("Azure disconnected"); return; }
    if (e.target.id === "useReal") { await chooseReal(voicePrefs.real || "gem:arjun"); return; }
    const charV = CHAR_VOICES.find((c) => c.id === (e.target.dataset.hearChar || e.target.dataset.useChar));
    if (charV && e.target.dataset.hearChar) { stopSpeaking(); enqueue((gen) => piperSay(charV.hear(), charV.id, voicePrefs.rate || 1, gen)); return; }
    if (charV) {
      voicePrefs.en = voicePrefs.hi = "hd:" + charV.id; voicePrefs.mode = "offline"; saveVoicePrefs();
      S = await api("/api/settings", { body: { ai_gender: charV.gender } }); renderSettings(); toast(charV.name + " is on (offline)");
      stopSpeaking(); enqueue((gen) => piperSay(charV.use, charV.id, voicePrefs.rate || 1, gen)); return;
    }
    if (e.target.id === "useOffline") { voicePrefs.mode = "offline"; saveVoicePrefs(); voiceView = "offline"; renderSettings(); toast("Offline voices active"); return; }
    if (e.target.dataset.test) {
      stopSpeaking();
      const tl = e.target.dataset.test;
      const line = tl === "hi" ? `नमस्ते, मैं ${AI_HI()} हूँ। मेरी आवाज़ ऐसी है।` : `Hi, I'm ${AI()}. This is how I sound.`;
      enqueue((gen) => utter(line, gen, true));
      return;
    }
    if (e.target.id === "voiceReset") { voicePrefs = { v: 3, ...VOICE_DEFAULTS }; saveVoicePrefs(); voiceView = null; renderSettings(); toast("Voice reset: Kokoro Heart (offline)"); return; }
    if (e.target.id === "resetBtn") { await api("/api/new-chat", { method: "POST" }); feed.innerHTML = ""; toast("New chat"); }
  });
  async function chooseReal(id) {
    const pr = studioPreset(id); if (!pr) return;
    voicePrefs.mode = "real"; voicePrefs.real = id; saveVoicePrefs(); voiceView = "real";
    if (/Hinglish/.test(pr.group + pr.desc) && S.settings.language !== "hinglish") {
      S = await api("/api/settings", { body: { language: "hinglish" } }); $("#langSel").value = "hinglish";
      toast(pr.name + " is active · Hinglish replies on");
    } else toast(pr.name + " is active");
    renderSettings();
  }
  $("#drawerBody").addEventListener("keydown", (e) => { if (e.target.id === "sdReq" && e.key === "Enter") { selfdevClick({ target: $("#sdStart") }); return; } const c = e.target.closest?.("[data-real]"); if (c && (e.key === "Enter" || e.key === " ") && e.target === c) { e.preventDefault(); chooseReal(c.dataset.real); } });
  $("#newChatBtn").addEventListener("click", async () => { await api("/api/new-chat", { method: "POST" }); feed.innerHTML = ""; emptyFeed(); setChatClosed(false); toast("New chat"); });
  function emptyFeed() { feed.innerHTML = `<div class="empty">Talk or type in Hindi or English.<br>Try “${esc(AI())}, play some Arijit Singh”.</div>`; }

  // ---------------------------------------------------------------- speech out
  let voices = [];
  function loadVoices() { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; }
  if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
  const VOICE = {
    companion: { en: ["Tara", "Veena", "Isha", "Samantha"], hi: ["Kiyara", "Lekha"], pitch: 1.08, rate: 1.03 },
    professional: { en: ["Rishi", "Aman", "Daniel"], hi: ["Lekha", "Kiyara"], pitch: 1, rate: 1.04 },
    venom: { en: ["Aman", "Rishi", "Daniel"], hi: ["Lekha"], pitch: 0.55, rate: 0.95 },
  };
  let browserVoiceBroken = false;
  const liveUtterances = new Set();
  let voicePrefs = {};
  try { voicePrefs = JSON.parse(localStorage.getItem("altron_voice") || "{}"); } catch { voicePrefs = {}; }
  // Default: Kokoro, offline (Heart for English/Hinglish, Alpha for Hindi script). Arjun stays the saved real voice.
  const CHAR_VOICES = [
    { id: "kokoro:x_zoro", name: "Zoro · swordsman voice", gender: "male", desc: "Deep, calm, offline Hinglish. Speaks Roman Hinglish the Indian way",
      hear: () => `Haan bolo, main ${AI()} hoon. Raasta mat bhoolna, main hoon na.`, use: "Theek hai. Ab main isi awaaz mein bolunga." },
    { id: "kokoro:x_nyra", name: "Nyra · night voice", gender: "female", desc: "Calm, low, offline Hinglish girl voice. Zoro talks as a girl with it",
      hear: () => `Main yahin hoon. Bolo, aaj raat kya karna hai?`, use: "Theek hai. Ab main isi awaaz mein baat karungi." },
    { id: "kokoro:x_pari", name: "Pari · anime girl voice", gender: "female", desc: "Sweet, bright, offline Hinglish girl voice. Zoro talks as a girl with it",
      hear: () => `Hiii! Main ${AI()} hoon. Aaj kya plan hai? Bolo na!`, use: "Yay! Ab main isi awaaz mein baat karungi." },
  ];
  const VOICE_DEFAULTS = { mode: "offline", real: "gem:arjun", en: "hd:kokoro:af_heart", hi: "hd:kokoro:hf_alpha" };
  if (voicePrefs.v !== 3) {
    for (const k of ["en", "hi"]) if ((voicePrefs[k] || "").startsWith("studio:")) delete voicePrefs[k];
    Object.assign(voicePrefs, { ...VOICE_DEFAULTS, real: voicePrefs.real || "gem:arjun", v: 3 });
    localStorage.setItem("altron_voice", JSON.stringify(voicePrefs));
  }
  function saveVoicePrefs() { localStorage.setItem("altron_voice", JSON.stringify(voicePrefs)); paintVoiceMeter(); }
  // Real-voice meter (top bar): how much of the free limit / credit is left, and when the stand-in is speaking.
  let voiceUsage = null;
  const fmtDur = (s) => { s = Math.max(0, s | 0); const h = Math.floor(s / 3600), m = Math.ceil((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };
  function paintVoiceMeter() {
    const el = $("#voiceMeter"); if (!el) return;
    const pr = S && vMode() === "real" ? studioPreset(voicePrefs.real || "gem:arjun") : null;
    if (!pr) { el.hidden = true; return; }
    const u = voiceUsage || S.voice_usage || {};
    let txt = "", tip = "", lvl = "";
    if (pr.provider === "gemini") {
      const g = u.gemini || {};
      if (!g.ready || g.left <= 0) { lvl = "warn"; txt = `free limit over · back in ${fmtDur(g.reset_in)}`; }
      else { txt = `~${g.left} of ${g.total} left today`; if (g.left <= 5) lvl = "low"; }
      tip = `Gemini studio voices: about ${g.total || 30} free replies a day (10 per model). Resets at midnight Pacific, about 1:30 PM IST (in ${fmtDur(g.reset_in)}). Used today: ${g.used || 0}.`;
    } else if (pr.provider === "sarvam") {
      const s = u.sarvam || {}, err = S.sarvam?.error;
      if (err) { lvl = "warn"; txt = /credit/i.test(err) ? "credit over · top up at dashboard.sarvam.ai" : err; }
      else { txt = `₹${Number(s.left || 0).toFixed(1)} left · ~${Math.floor((s.chars_left || 0) / 200)} replies`; if ((s.left || 0) < 10) lvl = "low"; }
      tip = `Sarvam credit (estimate): ₹${Number(s.left || 0).toFixed(2)} left of ₹${Number(s.balance_start ?? 100).toFixed(2)}. This month: ${Number(s.month_chars || 0).toLocaleString("en-IN")} characters (₹${Number(s.month_cost || 0).toFixed(2)}).`;
    } else if (pr.provider === "azure") {
      const a = u.azure || {};
      txt = `${Math.round((a.left || 0) / 1000)}k of ${Math.round((a.total || 0) / 1000)}k characters left this month`;
      if ((a.left || 0) < 20000) lvl = (a.left || 0) <= 0 ? "warn" : "low";
      tip = `Azure free tier: ${Number(a.total || 0).toLocaleString("en-IN")} characters a month. Used: ${Number(a.used || 0).toLocaleString("en-IN")}.`;
    }
    if (Date.now() < downUntil(pr.provider)) { lvl = "warn"; txt += " · offline voice"; tip += " The real voice failed, so its offline stand-in is speaking for a few minutes."; }
    el.innerHTML = `<i></i><b>${esc(pr.name)}</b> · ${esc(txt)}`;
    el.className = "pill vmeter " + lvl;
    el.title = tip + " Click for voice settings.";
    el.hidden = false;
  }
  async function refreshVoiceMeter() {
    try { voiceUsage = await api("/api/voice_usage"); } catch (e) { /* keep the last numbers */ }
    paintVoiceMeter();
  }
  $("#voiceMeter").addEventListener("click", () => { voiceView = "real"; $("#drawer").hidden = false; renderSettings(); });
  setInterval(paintVoiceMeter, 30000);
  // Auto voice per persona: first HD voice that matches wins (Companion = the female voice).
  const HD_PICK = {
    companion: { hi: [/^mac:Kiyara \(Premium/, /^mac:Kiyara/, /priyamvada/], en: [/^mac:(Isha|Veena|Tara).*Premium/, /^mac:(Isha|Veena|Tara)/] },
    professional: { hi: [/pratham/], en: [/^mac:(Rishi|Aman).*Premium/, /^mac:(Rishi|Aman)/] },
    venom: { hi: [/rohan/], en: [/^mac:Aman/] },
  };
  // character voices (kokoro:x_*) speak Hinglish, Hindi and English, so they're offered in both lists
  const hdVoices = (lang) => (S?.neural_voices || []).filter((v) => v.lang === lang || /^kokoro:x_/.test(v.id));
  const prefHd = (val) => (val && /^(hd|piper):/.test(val) ? val.replace(/^(hd|piper):/, "") : null);
  function voiceOptions(lang) {
    const seen = new Set();
    const list = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang) && !seen.has(v.name) && seen.add(v.name))
      .sort((a, b) => (/IN/i.test(b.lang) - /IN/i.test(a.lang)) || a.name.localeCompare(b.name));
    const cur = voicePrefs[lang] || "", curHd = prefHd(cur);
    const sel = (v) => (v === cur ? "selected" : "");
    const k = kiyara();
    let html = `<option value="">${k ? "Default · " + esc(k.name) + " " + esc(k.quality) : "Default"}</option>`
      + `<option value="persona" ${sel("persona")}>Persona voices</option><option value="default" ${sel("default")}>Browser standard voice</option>`;
    const ko = hdVoices(lang).filter((v) => v.quality === "Kokoro");
    if (ko.length) html += `<optgroup label="Kokoro · natural, offline">` + ko.map((v) =>
      `<option value="hd:${esc(v.id)}" ${v.id === curHd ? "selected" : ""}>${esc(v.name)} · ${esc(v.desc)}${v.gender ? " · " + v.gender : ""}</option>`).join("") + `</optgroup>`;
    const hv = hdVoices(lang).filter((v) => v.quality !== "Kokoro");
    if (hv.length) html += `<optgroup label="HD voices">` + hv.map((v) =>
      `<option value="hd:${esc(v.id)}" ${v.id === curHd ? "selected" : ""}>${esc(v.name)} · ${esc(v.quality)}${v.gender ? " · " + v.gender : ""}</option>`).join("") + `</optgroup>`;
    const sys = list.length ? list.map((v) => [v.name, `${v.name} · ${v.lang}`]) : (lang === "hi" ? ["Kiyara", "Lekha"] : ["Rishi", "Aman", "Tara"]).map((n) => [n, n]);
    html += `<optgroup label="Browser voices">` + sys.map(([val, label]) => `<option value="${esc(val)}" ${sel(val)}>${esc(label)}</option>`).join("") + `</optgroup>`;
    return html;
  }
  // the default voice: Kiyara Premium (falls back to Kiyara Enhanced), for Hindi and English alike
  function kiyara() {
    const all = S?.neural_voices || [];
    return all.find((v) => /^mac:Kiyara \(Premium/.test(v.id)) || all.find((v) => /^mac:Kiyara/.test(v.id)) || null;
  }
  function pickVoice(lang, forceOffline) {
    const base = VOICE[document.body.dataset.persona] || VOICE.professional;
    const p = { ...base, rate: voicePrefs.rate || base.rate, pitch: voicePrefs.pitch || base.pitch };
    const nb = neuralBroken();
    const hv = nb ? [] : hdVoices(lang);
    if (!forceOffline && vMode() === "real") {
      const preset = studioPreset(voicePrefs.real || "gem:arjun");
      if (preset) return { studio: preset, p: { ...p, rate: voicePrefs.rate || 1 }, name: preset.name };
    }
    if (!voicePrefs[lang] && !nb) { const k = kiyara(); if (k) return { piper: k.id, p, name: k.id }; }
    if (voicePrefs[lang] === "default") {   // the plain standard voice: no persona pitch or speed
      const pool = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang));
      const v = pool.find((x) => x.default) || pool.find((x) => /IN/i.test(x.lang)) || pool[0];
      return { v, p: { ...p, rate: voicePrefs.rate || 1, pitch: voicePrefs.pitch || 1 }, name: lang === "hi" ? "Lekha" : undefined };
    }
    const chosen = prefHd(voicePrefs[lang]);
    if (chosen && hv.some((v) => v.id === chosen)) return { piper: chosen, p, name: chosen };
    if ((!voicePrefs[lang] || voicePrefs[lang] === "persona") && hv.length) {   // persona voices: each persona's HD voice
      for (const re of (HD_PICK[document.body.dataset.persona] || HD_PICK.professional)[lang]) {
        const v = hv.find((x) => re.test(x.id)); if (v) return { piper: v.id, p, name: v.id };
      }
      if (lang === "hi") return { piper: hv[0].id, p, name: hv[0].id };
    }
    const pool = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang));
    if (voicePrefs[lang] && voicePrefs[lang] !== "persona" && !chosen) { const v = pool.find((x) => x.name === voicePrefs[lang]); if (v || ttsEngine === "mac") return { v, p, name: voicePrefs[lang].split(" (")[0] }; }
    for (const name of p[lang]) { const v = pool.find((x) => x.name.includes(name)); if (v) return { v, p, name }; }
    const v = pool.find((x) => /IN/i.test(x.lang)) || pool[0];
    return { v, p, name: p[lang][0] };
  }
  // play a neural (Piper) voice: one sentence at a time so it starts quickly and stops cleanly
  // If the Mac voice fails once (busy, restarting), use the browser voice for a minute, then go back:
  // never switch voices for the rest of the session over one hiccup.
  let curAudio = null, neuralBrokenUntil = 0;
  function neuralBroken() { return Date.now() < neuralBrokenUntil; }   // offline (Kokoro/Piper) voices failed recently
  async function piperSay(text, id, rate, gen, pitch = 1) {
    const get = (s) => fetch("/api/tts", { method: "POST", headers: { "X-Altron-Token": TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ text: s, voice: id, rate }) })
      .then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    const parts = sentences(text);
    let next = get(parts[0]);
    for (let i = 0; i < parts.length; i++) {
      const blob = await next;
      if (gen !== speechGen) return;
      if (!blob) return i === 0 ? false : true;
      next = i + 1 < parts.length ? get(parts[i + 1]) : null;   // render the next sentence while this one plays
      await new Promise((res) => {
        const url = URL.createObjectURL(blob), a = new Audio(url);
        curAudio = a;
        const done = () => { URL.revokeObjectURL(url); if (curAudio === a) curAudio = null; res(); };
        a.onended = a.onerror = done; a.onpause = done;
        if (pitch !== 1) { a.preservesPitch = false; a.mozPreservesPitch = false; a.webkitPreservesPitch = false; a.playbackRate = pitch; }
        a.play().catch(done);
      });
    }
    return true;
  }

  // Studio voices (Gemini): the whole reply streams as raw 24 kHz PCM and plays as it arrives.
  let actx = null, studioAbort = null, studioToastAt = 0;
  const studioDown = {};   // provider -> time until which its offline stand-in speaks (after a failure)
  const downUntil = (prov) => studioDown[prov || "gemini"] || 0;
  const studioSrcs = new Set();
  function audioCtx() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume().catch(() => {});
    return actx;
  }
  ["pointerdown", "keydown"].forEach((ev) => window.addEventListener(ev, () => { if (actx && actx.state === "suspended") actx.resume().catch(() => {}); }, true));
  async function studioSay(text, preset, rate, gen) {
    const ctx = audioCtx(), ctl = new AbortController();
    studioAbort = ctl;
    let res;
    try {
      res = await fetch("/api/tts/stream", { method: "POST", signal: ctl.signal, headers: { "X-Altron-Token": TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice: preset.id, rate }) });
    } catch (e) { return gen === speechGen ? false : true; }
    if (gen !== speechGen) return true;
    if (!res.ok || !res.body) return false;
    const hz = +res.headers.get("X-Sample-Rate") || 24000, reader = res.body.getReader();
    let at = ctx.currentTime + 0.12, carry = null, any = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || gen !== speechGen) break;
        let b = value;
        if (carry) { const m = new Uint8Array(carry.length + b.length); m.set(carry); m.set(b, carry.length); b = m; carry = null; }
        if (b.length % 2) { carry = b.slice(-1); b = b.slice(0, -1); }
        const n = b.length / 2; if (!n) continue;
        const dv = new DataView(b.buffer, b.byteOffset, b.length), buf = ctx.createBuffer(1, n, hz), ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) ch[i] = dv.getInt16(i * 2, true) / 32768;
        const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
        at = Math.max(at, ctx.currentTime + 0.02); src.start(at); at += buf.duration; any = true;
        studioSrcs.add(src); src.onended = () => studioSrcs.delete(src);
      }
    } catch (e) { if (!any) return gen === speechGen ? false : true; }
    while (gen === speechGen && ctx.currentTime < at - 0.02) await new Promise((r) => setTimeout(r, Math.min(150, (at - ctx.currentTime) * 1000)));
    return any || gen !== speechGen;
  }
  function stopStudio() {
    if (studioAbort) { try { studioAbort.abort(); } catch (_) {} studioAbort = null; }
    studioSrcs.forEach((s) => { try { s.stop(); } catch (_) {} }); studioSrcs.clear();
  }

  function cleanForSpeech(t) {
    return t.replace(/https?:\/\/\S+/g, "").replace(/[*_#`>|]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1")
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").replace(/\s+/g, " ").trim();
  }
  function sentences(t) { return t.match(/[^.!?।\n]+[.!?।]*\s*/g)?.map((s) => s.trim()).filter(Boolean) || [t]; }

  let speechGen = 0;
  let queue = Promise.resolve();
  let speakingCount = 0;
  function enqueue(fn) {
    const gen = speechGen;
    speakingCount++;
    if (state !== "listening" || !capturing) setState("speaking");
    queue = queue.then(() => (gen === speechGen ? fn(gen) : null)).catch(() => {}).finally(() => {
      speakingCount--;
      if (speakingCount === 0 && gen === speechGen) afterSpeech();
    });
    return queue;
  }
  // a real (studio) voice; after a failure keep using its offline stand-in for 10 minutes, so the voice doesn't flip every reply
  function studioUtter(text, studio, rate, gen) {
    text = cleanForSpeech(text);
    if (!text) return Promise.resolve();
    // Offline stand-in: Hinglish/Hindi goes to the matching offline Hinglish character voice (Kokoro), English to the Mac voice.
    const hing = speaksHindi(text) && !neuralBroken() && (S?.neural_voices || []).some((v) => v.id === "kokoro:x_zoro");
    const female = /kiyara|lekha|female|veena|isha/i.test(studio.fallback + " " + (studio.gender || ""));
    const standIn = () => hing ? piperSay(text, female ? "kokoro:x_nyra" : "kokoro:x_zoro", rate * studio.rate, gen)
                               : piperSay(text, studio.fallback, (rate * studio.rate) / studio.pitch, gen, studio.pitch);
    if (Date.now() < downUntil(studio.provider)) return standIn().finally(paintVoiceMeter);
    return studioSay(text, studio, rate, gen).then((ok) => {
      refreshVoiceMeter();
      if (ok !== false || gen !== speechGen) return;
      studioDown[studio.provider || "gemini"] = Date.now() + 10 * 60000;
      if (Date.now() - studioToastAt > 10 * 60000) { studioToastAt = Date.now(); toast("Real voice unavailable (offline or today's free limit), using its offline stand-in"); }
      return standIn();
    });
  }
  function utter(text, gen, forceOffline) {
    text = cleanForSpeech(text);
    if (!text) return Promise.resolve();
    const lang = speaksHindi(text) ? "hi" : "en";
    const { v, p, name, piper, studio } = pickVoice(lang, forceOffline);
    if (studio) return studioUtter(text, studio, p.rate, gen);
    if (piper) return piperSay(text, piper, p.rate, gen).then((ok) => { if (ok === false && gen === speechGen) { neuralBrokenUntil = Date.now() + 60000; return utter(text, gen, forceOffline); } });
    const macSay = (t) => {
      api("/api/say", { body: { text: t, voice: name, rate: p.rate } }).catch(() => {});
      return new Promise((res) => setTimeout(res, Math.min(30000, 500 + t.length * (lang === "hi" ? 85 : 70) / p.rate)));
    };
    if (ttsEngine === "mac" || browserVoiceBroken || !window.speechSynthesis || !v) return macSay(text);
    return sentences(text).reduce((pr, s) => pr.then(() => new Promise((res) => {
      if (gen !== speechGen) return res();
      if (browserVoiceBroken) return macSay(s).then(res);
      const u = new SpeechSynthesisUtterance(s);
      u.voice = v; u.lang = v.lang; u.pitch = p.pitch; u.rate = p.rate;
      liveUtterances.add(u);   // keep a reference, or the browser may drop it and never finish
      let started = false, done = false;
      const finish = () => { if (done) return; done = true; liveUtterances.delete(u); clearTimeout(t1); clearTimeout(t2); res(); };
      u.onstart = () => { started = true; };
      u.onend = finish;
      u.onerror = (e) => { if (e.error === "interrupted" || e.error === "canceled") return finish(); browserVoiceBroken = true; speechSynthesis.cancel(); macSay(s).then(finish); };
      // Some browsers (Brave with strict shields) accept speak() but never play it: fall back to the Mac voice.
      const t1 = setTimeout(() => { if (!started && !done && gen === speechGen) { browserVoiceBroken = true; speechSynthesis.cancel(); macSay(s).then(finish); } }, 2500);
      const t2 = setTimeout(finish, 4000 + s.length * 150 / p.rate);   // never hang the queue
      speechSynthesis.speak(u);
    })), Promise.resolve());
  }
  function speak(text) { if (!isActive || inCall || (S && !S.settings.speak_replies)) return Promise.resolve(); return enqueue((gen) => utter(text, gen)); }
  function stopSpeaking() {
    speechGen++;
    if (curAudio) { try { curAudio.pause(); } catch (_) {} curAudio = null; }
    stopStudio();
    if (window.speechSynthesis) speechSynthesis.cancel();
    speakingCount = 0; queue = Promise.resolve();
  }
  function afterSpeech() {
    if (sleepAfterSpeech) { sleepAfterSpeech = false; goSleep(); return; }
    if (state === "speaking") {
      if (lastWasVoice && !micMuted) { awakeUntil = Date.now() + 12000; setState("listening"); }
      else setState(wakeOn && !micMuted ? "sleeping" : "idle");
    }
  }

  // ---------------------------------------------------------------- asking
  let lastWasVoice = false;
  let busy = false;
  async function ask(text, fromVoice) {
    text = text.trim(); if (!text) return;
    if (busy) { toast("Still working on the last one… (Esc to stop)"); return; }
    busy = true; lastWasVoice = fromVoice;
    stopSpeaking();
    addMsg("me", text);
    setState("thinking");
    try {
      const r = await api("/api/chat", { body: { text } });
      if (r.reply) {
        const botEl = addMsg("bot", r.reply, r.mode === "offline" ? "offline basics" : r.mode === "gemini" ? "Gemini" + (r.ms ? " · " + (r.ms / 1000).toFixed(1) + "s" : "") : r.mode === "openai" ? "ChatGPT" + (r.ms ? " · " + (r.ms / 1000).toFixed(1) + "s" : "") : r.mode === "nvidia" ? "NVIDIA" + (r.ms ? " · " + (r.ms / 1000).toFixed(1) + "s" : "") : r.mode === "local" ? "offline AI" + (r.ms ? " · " + (r.ms / 1000).toFixed(1) + "s" : "") : r.ms ? (r.ms / 1000).toFixed(1) + "s" : "");
        addFeedback(botEl, text, r.reply);
        busy = false;
        await speak(r.reply);
        if (!S?.settings.speak_replies) afterSpeech();
      } else { busy = false; setState(wakeOn ? "sleeping" : "idle"); }
    } catch (e) {
      busy = false;
      addMsg("sys", "Couldn't reach " + AI() + ": " + e.message);
      setState(wakeOn ? "sleeping" : "idle");
    }
    refresh();
  }
  $("#askForm").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#askInput").value; $("#askInput").value = ""; if (v.trim()) setChatClosed(false); ask(v, false); });

  function goSleep() {
    stopSpeaking(); awakeUntil = 0;
    setState(wakeOn ? "sleeping" : "idle");
  }

  // ---------------------------------------------------------------- microphone + VAD
  let ctx = null, stream = null, proc = null, level = 0, floor = 0.006;
  let hearing = false;
  let capturing = false, manual = false, held = false, seg = [], pre = [], loud = 0, silentMs = 0, segMs = 0;
  let inCall = false;   // on a Zoro call: Zoro neither listens nor speaks
  const FRAME = 2048;
  async function startMic() {
    if (micMuted) { toast("The mic is muted. Press the mic-off button (or N) to let " + AI() + " listen.", 3500); return false; }
    if (stream) return true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      toast("Microphone blocked. Allow it in the browser's site settings.", 5000);
      return false;
    }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(FRAME, 1, 1);
    src.connect(proc); proc.connect(ctx.destination);
    proc.onaudioprocess = (e) => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
    return true;
  }
  // Mic mute: Zoro can't listen at all (no wake word, no talk button, no interrupting), and the browser
  // lets go of the microphone so the Mac's mic indicator turns off. Remembered across reloads.
  function releaseMic() {
    capturing = false; manual = false; held = false; seg = []; pre = []; loud = 0;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (proc) { try { proc.disconnect(); } catch (_) {} proc = null; }
    if (ctx) { ctx.close().catch(() => {}); ctx = null; }
    level = 0;
  }
  function paintMicOff() {
    $("#micOffBtn").setAttribute("aria-pressed", String(micMuted));
    $("#micOffBtn").title = micMuted ? `Unmute the microphone (N)` : `Mute the microphone so ${AI()} can't listen (N)`;
    document.body.classList.toggle("micoff", micMuted);
  }
  function setMicMuted(on) {
    micMuted = on; localStorage.setItem("altron_micoff", on ? "1" : "0");
    if (on) { releaseMic(); if (state === "listening" || state === "sleeping") setState("idle"); }
    else if (wakeOn) { startMic().then((ok) => { if (ok) { ctx.resume(); if (state === "idle") setState("sleeping"); } }); }
    paintMicOff(); paintTele();
    toast(on ? `Mic muted. ${AI()} can't hear anything; type to chat.` : wakeOn ? `Mic on. Listening for “${AI()}”` : "Mic on");
  }
  $("#micOffBtn").addEventListener("click", () => setMicMuted(!micMuted));
  window.addEventListener("keydown", (e) => {
    if ((e.key === "n" || e.key === "N") && !e.metaKey && !e.ctrlKey && !e.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) setMicMuted(!micMuted);
  });
  function frameMs() { return (FRAME / (ctx?.sampleRate || 48000)) * 1000; }

  function listeningAllowed() {
    if (!isActive || micMuted || inCall) return false;
    if (held || manual) return true;
    if (state === "sleeping" || state === "listening") return true;
    if (state === "speaking" && S?.settings.voice_interrupt) return true;
    return false;
  }

  function onFrame(buf) {
    let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    level = level * 0.6 + rms * 0.4;
    const fm = frameMs();
    if (!capturing) {
      pre.push(buf); while (pre.length * fm > 450) pre.shift();
      if (rms < floor * 2.5 || floor < 0.002) floor = floor * 0.97 + rms * 0.03;
    }
    if (!listeningAllowed()) { loud = 0; return; }
    const speakingNow = state === "speaking";
    const thr = speakingNow ? Math.max(0.045, floor * 6)
      : state === "sleeping" ? Math.max(0.022, floor * 4) : Math.max(0.012, floor * 3.2);
    const need = speakingNow ? 7 : 3;
    if (!capturing) {
      loud = rms > thr || held ? loud + 1 : 0;
      if (loud >= need || held) { beginCapture(); }
      return;
    }
    seg.push(buf); segMs += fm;
    silentMs = rms > thr * 0.55 ? 0 : silentMs + fm;
    const endSilence = state === "sleeping" ? 650 : 950;
    if ((!held && silentMs > endSilence) || segMs > 15000) endCapture();
  }

  function beginCapture() {
    capturing = true; seg = pre.slice(); pre = []; silentMs = 0; segMs = seg.length * frameMs(); loud = 0;
    if (state === "speaking") { stopSpeaking(); setState("listening"); awakeUntil = Date.now() + 12000; }
    if (state !== "sleeping") $("#heard").innerHTML = "<b>…</b>";
  }

  let sttErrShown = false;
  async function endCapture() {
    capturing = false;
    const wasManual = manual; manual = false;
    const chunks = seg; seg = [];
    if (chunks.length * frameMs() < 350) return;
    const wav = encodeWav(chunks, ctx.sampleRate);
    const mode = state === "sleeping" && !wasManual ? "wake" : "command";
    if (mode === "wake" && hearing) return;   // one wake check at a time
    if (mode === "command") status("Understanding…");
    const fd = new FormData(); fd.append("audio", wav, "speech.wav"); fd.append("mode", mode);
    let r;
    hearing = true;
    try { r = await api("/api/hear", { body: fd }); } catch (e) { status("Speech error: " + e.message); return; }
    finally { hearing = false; }
    if (r.error) {   // the speech engine can't run on this computer (e.g. Windows blocked it): say so once, don't loop
      if (!sttErrShown) { sttErrShown = true; toast(r.error, 9000); }
      if (wakeOn) { wakeOn = false; localStorage.setItem("altron_wake", "0"); $("#wakeBtn").setAttribute("aria-pressed", "false"); paintTele(); }
      setState("idle"); status("Voice input is off on this computer. Type instead."); return;
    }
    const text = (r.text || "").trim();
    if (mode === "wake") {
      if (r.woke) {
        chime();
        if (r.rest && r.rest.split(/\s+/).length >= 2) { $("#heard").innerHTML = `“<b>${esc(r.rest)}</b>”`; ask(r.rest, true); }
        else { awakeUntil = Date.now() + 9000; setState("listening"); $("#heard").textContent = "Yes?"; }
      }
      return;
    }
    if (!text) { if (state === "listening") status("Didn't catch that"); $("#heard").textContent = ""; return; }
    $("#heard").innerHTML = `“<b>${esc(text)}</b>”`;
    if (pendingConfirm) { voiceConfirm(text); return; }
    if (r.sleep) { addMsg("me", text); goSleep(); speak(HINDI.test(text) ? "ठीक है, बाय!" : "Bye! Call me when you need me."); return; }
    ask(r.woke ? r.rest || text : text, true);
  }

  function encodeWav(chunks, rate) {
    const target = 16000, ratio = rate / target;
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const outLen = Math.floor(total / ratio);
    const all = new Float32Array(total); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    const pcm = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio), end = Math.min(total, Math.floor((i + 1) * ratio));
      let s = 0; for (let j = start; j < end; j++) s += all[j];
      const v = Math.max(-1, Math.min(1, s / Math.max(1, end - start)));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(buf);
    const w = (p, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(p + i, s.charCodeAt(i)); };
    w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, target, true);
    dv.setUint32(28, target * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, "data");
    dv.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return new Blob([buf], { type: "audio/wav" });
  }

  function chime(freqs = [660, 990]) {
    const ctx = audioCtx();   // the speaker's audio context: works even when the mic is muted
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.09 + 0.25);
      o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + i * 0.09); o.stop(ctx.currentTime + i * 0.09 + 0.3);
    });
  }

  // mic button = talk once
  $("#micBtn").addEventListener("click", async () => {
    if (!(await startMic())) return;
    ctx.resume();
    if (state === "listening" && !capturing) { setState(wakeOn ? "sleeping" : "idle"); return; }
    stopSpeaking(); chime([880]);
    manual = true; awakeUntil = Date.now() + 8000; setState("listening");
  });
  $("#wakeBtn").addEventListener("click", async () => {
    if (!wakeOn && !(await startMic())) return;
    wakeOn = !wakeOn; localStorage.setItem("altron_wake", wakeOn ? "1" : "0");
    $("#wakeBtn").setAttribute("aria-pressed", String(wakeOn));
    if (ctx) ctx.resume();
    if (state === "idle" || state === "sleeping") setState(wakeOn ? "sleeping" : "idle");
    toast(wakeOn ? `Listening for “${AI()}” (speech stays on this laptop)` : "Wake word off"); paintTele();
  });
  $("#wakeBtn").setAttribute("aria-pressed", String(wakeOn));

  // hold Space to talk
  const typing = () => ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  window.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") { stopAll(); $("#drawer").hidden = true; document.body.classList.remove("sb-open"); return; }
    if (e.code === "Space" && !typing() && !e.repeat) {
      e.preventDefault();
      if (!(await startMic())) return;
      ctx.resume(); stopSpeaking(); held = true; setState("listening");
    }
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "Space" && held) { held = false; if (capturing) endCapture(); }
  });
  function stopAll() {
    stopSpeaking(); api("/api/stop", { method: "POST" }).catch(() => {});
    if ($("#board").hidden === false) closeBoard();
    if (!$("#alarmBox").hidden) stopAlarm();
    status("Stopped"); setTimeout(() => setState(wakeOn ? "sleeping" : "idle"), 700);
  }
  $("#stopBtn").addEventListener("click", stopAll);

  // follow-up window runs out
  setInterval(() => {
    if (state === "listening" && !capturing && !held && !manual && awakeUntil && Date.now() > awakeUntil) {
      awakeUntil = 0; $("#heard").textContent = ""; setState(wakeOn ? "sleeping" : "idle");
    }
  }, 500);

  // ---------------------------------------------------------------- confirm
  function showConfirm(ev) {
    pendingConfirm = ev.id;
    $("#confirmText").textContent = ev.text;
    $("#confirmBox").hidden = false;
    $("#confirmNo").focus();
    chime([520, 520]);
    awakeUntil = Date.now() + 60000;
    speak(HINDI.test(ev.text) ? ev.text + " हाँ या ना?" : ev.text.split("\n")[0] + " Yes or no?").then(() => { if (pendingConfirm) setState("listening"); });
  }
  function answerConfirm(v) {
    if (!pendingConfirm) return;
    api("/api/answer", { body: { id: pendingConfirm, value: v } }).catch(() => {});
    pendingConfirm = null; $("#confirmBox").hidden = true; setState("thinking");
  }
  function voiceConfirm(text) {
    const t = text.toLowerCase();
    if (/\b(no|nope|nahi|nahin|mat|cancel|don'?t|stop)\b|नहीं|मत|ना\b/.test(t)) answerConfirm(false);
    else if (/\b(yes|yeah|yep|haan|han|ha|haa|ok|okay|sure|do it|send|kar do|bhej do|go ahead|confirm)\b|हाँ|हां|ठीक|करो|भेजो/.test(t)) answerConfirm(true);
    else speak(HINDI.test(text) ? "हाँ या ना बोलिए।" : "Please say yes or no.");
  }
  $("#confirmYes").addEventListener("click", () => answerConfirm(true));
  $("#confirmNo").addEventListener("click", () => answerConfirm(false));

  // ---------------------------------------------------------------- alarm
  let alarmBeep = null, alarmLabel = "";
  function showAlarm(ev) {
    alarmLabel = ev.text;
    $("#alarmText").textContent = ev.text;
    $("#alarmBox").hidden = false;
    if (ev.kind === "reminder") { chime([700, 900, 1100]); speak(ev.text); return; }
    const beep = () => chime([880, 880, 1320]);
    beep(); alarmBeep = setInterval(beep, 1200);
    speak(ev.text);
  }
  function stopAlarm() { clearInterval(alarmBeep); alarmBeep = null; $("#alarmBox").hidden = true; stopSpeaking(); }
  $("#alarmStop").addEventListener("click", stopAlarm);
  $("#alarmSnooze").addEventListener("click", async () => { stopAlarm(); S = await api("/api/snooze", { body: { minutes: 5, label: alarmLabel } }); renderTab(); toast("Snoozed 5 minutes"); });

  // ---------------------------------------------------------------- camera
  async function cameraFrame(id) {
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
      const v = $("#cam"); v.srcObject = s; await v.play();
      await new Promise((r) => setTimeout(r, 900));
      const c = document.createElement("canvas"); c.width = 960; c.height = Math.round(960 * v.videoHeight / v.videoWidth) || 540;
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      send({ type: "answer", id, value: c.toDataURL("image/jpeg", 0.8) });
      toast("📷 Took a photo");
    } catch (e) {
      send({ type: "answer", id, value: null });
      toast("Camera blocked. Allow it in the browser's site settings.");
    } finally { s?.getTracks().forEach((t) => t.stop()); }
  }

  // ---------------------------------------------------------------- whiteboard
  const COLORS = { white: "#f8fafc", yellow: "#fde047", cyan: "#67e8f9", pink: "#f9a8d4", green: "#86efac", orange: "#fdba74" };
  const NS = "http://www.w3.org/2000/svg";
  function el(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]); return e; }
  function drawShape(svg, d) {
    const col = COLORS[d.color] || COLORS.white;
    const stroke = { stroke: col, "stroke-width": 4, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" };
    let e;
    const n = (v, def = 0) => (typeof v === "number" && isFinite(v) ? v : def);
    switch (d.shape) {
      case "text":
        e = el("text", { x: n(d.x), y: n(d.y), fill: col, "font-size": Math.max(14, Math.min(64, n(d.size, 30))), class: "appear" });
        e.textContent = d.text || ""; svg.appendChild(e); return;
      case "line": case "arrow":
        e = el("line", { x1: n(d.x), y1: n(d.y), x2: n(d.x2), y2: n(d.y2), ...stroke, "marker-end": d.shape === "arrow" ? "url(#arrowhead)" : null }); break;
      case "rect": e = el("rect", { x: n(d.x), y: n(d.y), width: n(d.w, 100), height: n(d.h, 60), rx: 6, ...stroke }); break;
      case "circle": e = el("circle", { cx: n(d.x), cy: n(d.y), r: n(d.r, 40), ...stroke }); break;
      case "polygon": e = el("polygon", { points: (d.points || []).map((p) => p.join(",")).join(" "), ...stroke }); break;
      case "highlight":
        e = el("rect", { x: n(d.x), y: n(d.y), width: n(d.w, 100), height: n(d.h, 40), rx: 8, fill: col, opacity: 0.18, class: "appear" });
        svg.insertBefore(e, svg.firstChild.nextSibling); return;
      default: return;
    }
    svg.appendChild(e);
    try { const len = e.getTotalLength ? e.getTotalLength() : 600; e.style.setProperty("--len", len); e.classList.add("draw"); } catch (_) { e.classList.add("appear"); }
  }
  function openBoard(ev) {
    const svg = $("#boardSvg");
    svg.innerHTML = `<defs><marker id="arrowhead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#f8fafc"/></marker></defs>`;
    $("#boardTitle").textContent = ev.title || "Whiteboard";
    $("#boardCaption").textContent = ""; $("#board").hidden = false;
    const steps = ev.steps || [];
    steps.forEach((st, i) => enqueue(async (gen) => {
      if ($("#board").hidden) return;
      $("#boardStep").textContent = `Step ${i + 1} of ${steps.length}`;
      (st.draw || []).forEach((d) => drawShape(svg, d));
      $("#boardCaption").textContent = st.say || "";
      if (S && !S.settings.speak_replies) { await new Promise((r) => setTimeout(r, 2500)); return; }
      await utter(st.say || "", gen);
    }));
  }
  function closeBoard() { $("#board").hidden = true; stopSpeaking(); setState(wakeOn ? "sleeping" : "idle"); }
  $("#boardClose").addEventListener("click", closeBoard);

  // ---------------------------------------------------------------- one active tab
  function setActive(on) {
    isActive = on;
    document.body.classList.toggle("inactive", !on);
    $("#otherTab").hidden = on;
    if (!on) { stopSpeaking(); if (capturing) { capturing = false; seg = []; } manual = false; held = false; setState("idle"); stopPeer(); }
    else { startPeer(); if (wakeOn && state === "idle") setState("sleeping"); }
  }
  function claimTab() { if (!isActive) { send({ type: "claim" }); setActive(true); } }
  ["pointerdown", "keydown"].forEach((t) => window.addEventListener(t, claimTab, true));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") claimTab(); });
  $("#otherTabBtn").addEventListener("click", claimTab);

  // ---------------------------------------------------------------- websocket
  let ws = null;
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(TOKEN)}`);
    ws.onmessage = (m) => {
      const ev = JSON.parse(m.data);
      switch (ev.type) {
        case "status": if (state === "thinking") status(ev.text); break;
        case "tool": activity(ev); break;
        case "confirm": showConfirm(ev); break;
        case "selfdev_changed": refresh(); break;
        case "restarting": showRestarting(); break;
        case "confirm_closed": if (pendingConfirm === ev.id) { pendingConfirm = null; $("#confirmBox").hidden = true; } break;
        case "camera_request": cameraFrame(ev.id); break;
        case "active": setActive(ev.you); break;
        case "speak": addMsg("bot", ev.text, ev.commentary ? "live commentary" : "update"); speak(ev.text); break;
        case "alarm": showAlarm(ev); addMsg("sys", ev.text); refresh(); break;
        case "board": openBoard(ev); break;
        case "persona": setPersona(ev.persona, false); break;
        case "zoro_call": if (isActive) startCall(ev.key, ev.name); break;
        case "zoro_message": if (isActive) sendMessage(ev.key, ev.text).then(() => toast(`💬 Sent to ${ev.name}`)); break;
        case "zoro_hangup": if (isActive) hangUp(); break;
        case "sleep": sleepAfterSpeech = true; break;
        case "watching": toast(ev.on ? "👁 Watching your screen — say “stop watching”" : "Stopped watching"); break;
        case "reminders_changed": case "memory_changed": case "macros_changed": case "jobs_changed": refresh(); break;
      }
    };
    ws.onclose = () => { status("Reconnecting…"); setTimeout(connect, 1500); };
    ws.onopen = () => { setState(state); if (document.hasFocus()) send({ type: "claim" }); };
  }

  // ---------------------------------------------------------------- the hologram
  // Ten 3D hologram styles share one renderer: a perspective camera (the mouse tilts it, dragging spins it),
  // the persona colours, voice energy, a projector base for the standing ones, and hologram scanlines.
  // Press H to cycle (Shift+H goes back).
  const cv = $("#orb"), g2 = cv.getContext("2d");
  const TAU = Math.PI * 2;
  const fib = (n) => Array.from({ length: n }, (_, i) => { const y = 1 - (i / (n - 1)) * 2, r = Math.sqrt(1 - y * y), th = Math.PI * (3 - Math.sqrt(5)) * i; return [Math.cos(th) * r, y, Math.sin(th) * r]; });
  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

  // geodesic sphere: icosahedron subdivided twice (162 points, 480 edges)
  const geo = (() => {
    const p = (1 + Math.sqrt(5)) / 2;
    let V = [[-1, p, 0], [1, p, 0], [-1, -p, 0], [1, -p, 0], [0, -1, p], [0, 1, p], [0, -1, -p], [0, 1, -p], [p, 0, -1], [p, 0, 1], [-p, 0, -1], [-p, 0, 1]];
    let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
    V = V.map(norm);
    for (let s = 0; s < 2; s++) {
      const cache = new Map(), nf = [];
      const mid = (a, b) => {
        const k = a < b ? a + "_" + b : b + "_" + a;
        if (!cache.has(k)) { V.push(norm([(V[a][0] + V[b][0]) / 2, (V[a][1] + V[b][1]) / 2, (V[a][2] + V[b][2]) / 2])); cache.set(k, V.length - 1); }
        return cache.get(k);
      };
      for (const [a, b, c] of F) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
      F = nf;
    }
    const E = new Set();
    for (const [a, b, c] of F) for (const [x, y] of [[a, b], [b, c], [c, a]]) E.add(x < y ? x * 1000 + y : y * 1000 + x);
    return { V, E: [...E].map((k) => [Math.floor(k / 1000), k % 1000]) };
  })();
  const dust = Array.from({ length: 140 }, () => { const u = Math.random() * 2 - 1, a = Math.random() * TAU, r = Math.cbrt(Math.random()) * 0.78, s = Math.sqrt(1 - u * u); return [Math.cos(a) * s * r, u * r, Math.sin(a) * s * r]; });
  const fibCore = fib(560), fibSmall = fib(90);
  const coreBars = new Float32Array(120);
  const sparks = Array.from({ length: 46 }, () => ({ a: Math.random() * TAU, r: Math.random(), v: 0.15 + Math.random() * 0.35, s: Math.random() }));
  const motes = Array.from({ length: 34 }, () => ({ x: Math.random() * 2 - 1, y: Math.random(), v: 0.15 + Math.random() * 0.4, s: Math.random() }));
  const stars = Array.from({ length: 1100 }, (_, i) => { const r = Math.pow(Math.random(), 0.7) * 1.35; return { r, a: (i % 3) * 2.094 + r * 3.2 + (Math.random() - 0.5) * 0.6 * (0.4 + r), y: gauss() * 0.06 * (1.5 - r), b: r < 0.3 || Math.random() < 0.18, s: Math.random() }; });
  const tess = Array.from({ length: 16 }, (_, i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1, i & 8 ? 1 : -1]);
  const tessE = []; for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) { const x = i ^ j; if (x && !(x & (x - 1))) tessE.push([i, j]); }
  const ripples = [];
  let look = [0, 0, 1], blinkAt = 4, blinkStart = -9;

  // colours
  const cssVar = (n, d) => getComputedStyle(document.body).getPropertyValue(n).trim() || d;
  function hexRgb(h) {
    h = h.replace("#", ""); if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function sprite(hex) {   // soft glowing dot, drawn once per colour
    const c = document.createElement("canvas"); c.width = c.height = 32;
    const g = c.getContext("2d"), [r, gg, b] = hexRgb(hex), grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(0.18, `rgba(${r},${gg},${b},1)`);
    grd.addColorStop(0.45, `rgba(${r},${gg},${b},.35)`); grd.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grd; g.fillRect(0, 0, 32, 32); return c;
  }
  let rgbA, rgbB, sprA, sprB, lastPersona = "", scan = null, scanU = 0;
  function loadColors() { rgbA = hexRgb(cssVar("--accent", "#5eead4")); rgbB = hexRgb(cssVar("--accent-2", "#818cf8")); sprA = sprite(cssVar("--accent", "#5eead4")); sprB = sprite(cssVar("--accent-2", "#818cf8")); }
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  // drawing helpers (C = the per-frame context)
  function mkProj(yaw, pitch, cx, cy, R, fov = 3.4) {
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return (x, y, z, out = [0, 0, 0]) => {
      const x1 = x * cyw - z * syw, z1 = x * syw + z * cyw, y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp, k = fov / (fov - z2);
      out[0] = cx + x1 * R * k; out[1] = cy + y2 * R * k; out[2] = z2; return out;
    };
  }
  function dot(C, x, y, s, b, a) { C.g.globalAlpha = Math.max(0, Math.min(1, a)); C.g.drawImage(b ? sprB : sprA, x - s / 2, y - s / 2, s, s); C.g.globalAlpha = 1; }
  function glow(C, x, y, r, col, a, white = 0) {
    const grd = C.g.createRadialGradient(x, y, 0, x, y, r);
    if (white) grd.addColorStop(0, `rgba(255,255,255,${white})`);
    grd.addColorStop(white ? 0.22 : 0, rgba(col, a)); grd.addColorStop(1, rgba(col, 0));
    C.g.fillStyle = grd; C.g.beginPath(); C.g.arc(x, y, r, 0, TAU); C.g.fill();
  }
  // segs: [ax, ay, bx, by, z] — drawn in 4 depth bands, nearer = brighter and thicker
  function wire(C, segs, col, a0 = 0.06, a1 = 0.12, w = 1) {
    const B = [[], [], [], []];
    for (const s of segs) B[Math.max(0, Math.min(3, Math.floor((s[4] + 1.1) * 1.8)))].push(s);
    B.forEach((list, bi) => {
      if (!list.length) return;
      C.g.strokeStyle = rgba(col, (a0 + bi * a1) * C.A); C.g.lineWidth = (0.8 + bi * 0.35) * w * C.u;
      C.g.beginPath(); for (const s of list) { C.g.moveTo(s[0], s[1]); C.g.lineTo(s[2], s[3]); } C.g.stroke();
    });
  }
  const edge = (p, q) => [p[0], p[1], q[0], q[1], (p[2] + q[2]) / 2];

  // projector base for the standing styles
  function drawBase(C) {
    const { g, W, u, cx, cy, R, A, t } = C, baseY = W * 0.84, rx = W * 0.27, ry = W * 0.055;
    const cone = g.createLinearGradient(0, baseY, 0, cy - R * 0.4);
    cone.addColorStop(0, rgba(rgbA, 0.22 * A)); cone.addColorStop(0.6, rgba(rgbA, 0.06 * A)); cone.addColorStop(1, rgba(rgbA, 0));
    g.fillStyle = cone; g.beginPath();
    g.moveTo(cx - rx * 0.82, baseY); g.lineTo(cx - R * 1.05, cy); g.lineTo(cx + R * 1.05, cy); g.lineTo(cx + rx * 0.82, baseY); g.closePath(); g.fill();
    g.save(); g.translate(cx, baseY); g.scale(1, ry / rx); glow({ g }, 0, 0, rx, rgbA, 0.35 * A, 0.0); g.restore();
    g.lineWidth = 1.4 * u;
    [[1, 0.6, 0.5], [0.78, -0.9, 0.7], [0.55, 1.4, 0.9]].forEach(([s, v, a], i) => {
      g.strokeStyle = rgba(i === 1 ? rgbB : rgbA, a * A); g.setLineDash([22 * u * s, 10 * u * s]); g.lineDashOffset = -t * 40 * v * u;
      g.beginPath(); g.ellipse(cx, baseY, rx * s, ry * s, 0, 0, TAU); g.stroke();
    });
    g.setLineDash([]);
    if (!C.preview) for (let i = ripples.length - 1; i >= 0; i--) {
      ripples[i] += 0.012; const r = ripples[i]; if (r > 1) { ripples.splice(i, 1); continue; }
      g.strokeStyle = rgba(rgbA, (1 - r) * 0.6 * A); g.lineWidth = 2 * u;
      g.beginPath(); g.ellipse(cx, baseY, rx * (0.4 + r * 1.1), ry * (0.4 + r * 1.1), 0, 0, TAU); g.stroke();
    }
    for (const m of motes) {
      if (!C.preview) { m.y += m.v * 0.004 * (1 + C.energy * 2); if (m.y > 1) { m.y = 0; m.x = Math.random() * 2 - 1; } }
      const yy = baseY - m.y * (baseY - cy + R * 0.3), spread = rx * 0.8 * (1 - m.y) + R * m.y;
      dot(C, cx + m.x * spread, yy, (2 + m.s * 3) * u, m.s > 0.7, Math.sin(m.y * Math.PI) * 0.6 * A);
    }
  }

  // ---- 1. Holo Globe
  const globeRings = [{ tx: 1.15, tz: 0.35, sp: 0.9, e: 2 }, { tx: -0.95, tz: -0.6, sp: -0.7, e: 1 }, { tx: 0.1, tz: 1.25, sp: 0.55, e: 2 }];
  function orbitRings(C, defs, base = 1.3, step = 0.1) {
    const pts = defs.map((rg, ri) => {
      const ca = Math.cos(rg.tx), sa = Math.sin(rg.tx), cz = Math.cos(rg.tz), sz = Math.sin(rg.tz), rr = base + ri * step, out = [];
      for (let k = 0; k <= 96; k++) {
        const a = (k / 96) * TAU, x = Math.cos(a) * rr, z0 = Math.sin(a) * rr, y1 = -z0 * sa, z1 = z0 * ca;
        out.push(C.P(x * cz - y1 * sz, x * sz + y1 * cz, z1));
      }
      return out;
    });
    return (front) => {
      const { g, u, A, t } = C; g.lineWidth = 1.6 * u;
      pts.forEach((p, ri) => {
        if (C.compact && ri) return;
        const col = ri === 1 ? rgbB : rgbA;
        for (let k = 0; k < 96; k++) {
          const z = (p[k][2] + p[k + 1][2]) / 2; if ((z >= 0) !== front) continue;
          g.strokeStyle = rgba(col, (0.12 + (z + 1.5) / 3 * 0.5) * A); g.beginPath(); g.moveTo(p[k][0], p[k][1]); g.lineTo(p[k + 1][0], p[k + 1][1]); g.stroke();
        }
        const rg = defs[ri];
        for (let e = 0; e < rg.e; e++) {
          const f = ((t * rg.sp * 0.25 + e / rg.e) % 1 + 1) % 1, idx = Math.floor(f * 96), q = p[idx];
          if ((q[2] >= 0) !== front) continue;
          const s = (10 + q[2] * 4) * u * (1 + C.energy * 0.5);
          for (let tr = 1; tr <= 6; tr++) { const pp = p[(idx - tr * Math.sign(rg.sp) + 96) % 96]; dot(C, pp[0], pp[1], s / 1.5, ri === 1, (1 - tr / 7) * 0.5 * A); }
          dot(C, q[0], q[1], s * 2, ri === 1, A);
        }
      });
    };
  }
  function drawGlobe(C) {
    const { t, cx, cy, R, A, u, energy, amp } = C;
    const rings = orbitRings(C, globeRings);
    rings(false);
    glow(C, cx, cy, R * (0.5 + energy * 0.22 + 0.04 * Math.sin(t * 2.4)), rgbA, 0.55 * A, 0.75 * A);
    glow(C, cx, cy, R * 1.9, rgbA, 0.08 * A + energy * 0.06);
    if (!C.compact) dust.forEach(([x, y, z], i) => { const j = 1 + 0.08 * Math.sin(t * 2 + i), q = C.P(x * j, y * j, z * j); dot(C, q[0], q[1], (2.5 + (q[2] + 1) * 2) * u, !(i % 4), (0.25 + (q[2] + 1) * 0.3) * A); });
    const band = C.state === "thinking" ? Math.sin(t * 3) * 0.9 : 9, P = geo.V.map((v) => {
      const w = 1 + amp * (Math.sin(v[1] * 7 + t * 6) * 0.6 + Math.sin(v[0] * 5 - t * 4 + v[2] * 3) * 0.4);
      const q = C.P(v[0] * w, v[1] * w, v[2] * w); q.push(Math.max(0, 1 - Math.abs(v[1] - band) * 5)); return q;
    });
    wire(C, geo.E.map(([a, b]) => edge(P[a], P[b])), rgbA, C.sleeping ? 0.05 : 0.07, C.sleeping ? 0.05 : 0.11);
    P.forEach((q, i) => { if (q[2] < -0.2 && !q[3]) return; const lit = (q[2] + 1) / 2 + q[3] * 1.2; dot(C, q[0], q[1], (2.5 + lit * 4 + energy * 3 * (i % 5 === 0)) * u, i % 9 === 0, (0.15 + lit * 0.55) * A); });
    rings(true);
  }

  // ---- 2. Neural Core (particle sphere, voice bar ring, HUD rings)
  function drawCore(C) {
    const { g, t, cx, cy, R, A, u, energy, amp, state, hud } = C;
    glow(C, cx, cy, R * 1.9, rgbA, 0.16 + energy * 0.18);
    glow(C, cx, cy, R * (0.42 + energy * 0.16 + 0.03 * Math.sin(t * 2.2)), rgbA, 0.45 * hud, 0.5 * hud);
    fibCore.forEach(([x, y, z], i) => {
      const w = 1 + amp * Math.sin(y * 6 + t * 5 + x * 3) + (state === "thinking" ? 0.05 * Math.sin(t * 4 + i) : 0), q = C.P(x * w, y * w, z * w), d = (q[2] + 1) / 2;
      dot(C, q[0], q[1], (3 + d * 7) * u * (i % 11 === 0 ? 1.5 : 1), i % 7 === 0, ((C.sleeping ? 0.18 : 0.25) + d * (C.sleeping ? 0.4 : 0.75)) * A);
    });
    const r0 = R * 1.22; g.lineCap = "round";
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * TAU; let want;
      if (state === "listening") want = energy * (0.35 + 0.65 * Math.abs(Math.sin(i * 1.7 + t * 11) * Math.sin(i * 0.31 - t * 5)));
      else if (state === "speaking") want = energy * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.9 + t * 13) * Math.cos(i * 0.21 + t * 4)));
      else if (state === "thinking") want = 0.5 * Math.max(0, Math.cos(a - t * 3.2)) ** 6 + 0.06;
      else want = 0.04 + 0.03 * Math.sin(i * 0.5 + t * 1.5);
      if (!C.preview) coreBars[i] += (want - coreBars[i]) * 0.25; else coreBars[i] = want;
      const len = (3 + coreBars[i] * 46) * u, ca = Math.cos(a), sa = Math.sin(a);
      g.strokeStyle = rgba(i % 2 ? rgbA : rgbB, (0.25 + coreBars[i] * 0.9) * hud); g.lineWidth = 2.2 * u;
      g.beginPath(); g.moveTo(cx + ca * r0, cy + sa * r0); g.lineTo(cx + ca * (r0 + len), cy + sa * (r0 + len)); g.stroke();
    }
    g.globalCompositeOperation = "source-over";
    const r1 = R * 1.47, r2 = R * 1.56; g.lineWidth = u;
    g.strokeStyle = rgba(rgbA, 0.18 * hud); g.beginPath(); g.arc(cx, cy, r1, 0, TAU); g.stroke();
    for (let k = 0; k < 72; k++) {
      const a = t * 0.08 + (k / 72) * TAU, long = k % 6 === 0, rr = (long ? 9 : 4) * u;
      g.strokeStyle = rgba(rgbA, (long ? 0.55 : 0.25) * hud); g.beginPath(); g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.lineTo(cx + Math.cos(a) * (r1 + rr), cy + Math.sin(a) * (r1 + rr)); g.stroke();
    }
    g.lineWidth = 2 * u;
    [[0, 0.9, 1], [2.1, 0.5, -1.4], [4, 1.2, 0.7]].forEach(([off, len, sp]) => { const a = off + t * 0.35 * sp; g.strokeStyle = rgba(rgbB, 0.5 * hud); g.beginPath(); g.arc(cx, cy, r2, a, a + len); g.stroke(); });
    if (state === "thinking") for (let k = 0; k < 24; k++) { const a = t * 4.2; g.strokeStyle = rgba(rgbA, (1 - k / 24) * 0.9); g.lineWidth = (3.2 - k * 0.1) * u; g.beginPath(); g.arc(cx, cy, r1 - 6 * u, a - k * 0.045, a - k * 0.045 + 0.05); g.stroke(); }
    g.globalCompositeOperation = "lighter";
    for (const p of sparks) {
      if (!C.preview) { p.r += p.v * 0.004 * (1 + energy * 3); if (p.r > 1) { p.r = 0; p.a = Math.random() * TAU; } }
      const d = R * (0.3 + p.r * 1.5);
      dot(C, cx + Math.cos(p.a + t * 0.1) * d, cy + Math.sin(p.a + t * 0.1) * d, (2 + p.s * 4) * u, p.s > 0.7, Math.sin(p.r * Math.PI) * 0.7 * hud);
    }
  }

  // ---- 3. DNA Helix
  function drawHelix(C) {
    const { t, cx, cy, R, A, u, amp, energy, state } = C, n = 64, S = [[], []];
    for (let s = 0; s < 2; s++) for (let i = 0; i < n; i++) {
      const y = -1.3 + (2.6 * i) / (n - 1), a = y * 2.6 + s * Math.PI + t * 0.5, r = 0.55 * (1 + amp * 2.2 * Math.sin(y * 8 - t * 6));
      S[s].push(C.P(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    glow(C, cx, cy, R * 1.6, rgbA, 0.08 * A + energy * 0.08);
    const pulse = state === "thinking" ? (t * 28) % n : -99;
    for (let i = 0; i < n; i += 2) {
      const p = S[0][i], q = S[1][i], m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
      const hot = Math.max(0, 1 - Math.abs(i - pulse) / 4);
      wire(C, [edge(p, m)], rgbA, 0.08 + hot * 0.5, 0.08); wire(C, [edge(m, q)], rgbB, 0.08 + hot * 0.5, 0.08);
    }
    S.forEach((st, s) => {
      wire(C, st.slice(1).map((q, i) => edge(st[i], q)), s ? rgbB : rgbA, 0.1, 0.16, 1.6);
      st.forEach((q, i) => { const hot = Math.max(0, 1 - Math.abs(i - pulse) / 3); dot(C, q[0], q[1], (4 + (q[2] + 1) * 3.5 + hot * 8) * u * (1 + energy * 0.3), s === 1, (0.3 + (q[2] + 1) * 0.35 + hot) * A); });
    });
  }

  // ---- 4. Warp Torus
  function drawTorus(C) {
    const { t, cx, cy, R, A, u, amp, energy } = C, MU = 40, MV = 14, P = [];
    for (let i = 0; i < MU; i++) {
      const row = [], ph = (i / MU) * TAU;
      for (let j = 0; j < MV; j++) {
        const th = (j / MV) * TAU, rr = 0.36 * (1 + amp * 3 * Math.sin(ph * 6 + t * 5)), k = 1 + rr * Math.cos(th);
        row.push(C.P(k * Math.cos(ph), rr * Math.sin(th), k * Math.sin(ph)));
      }
      P.push(row);
    }
    const segs = [];
    for (let i = 0; i < MU; i++) for (let j = 0; j < MV; j++) { segs.push(edge(P[i][j], P[(i + 1) % MU][j]), edge(P[i][j], P[i][(j + 1) % MV])); }
    glow(C, cx, cy, R * 0.75, rgbB, 0.35 * A + energy * 0.3, 0.4 * A);
    wire(C, segs, rgbA, 0.05, 0.1);
    for (let k = 0; k < 36; k++) {   // energy flowing round the ring
      const ph = (k / 36) * TAU + t * (0.6 + (k % 3) * 0.2), th = (k * 2.4) % TAU, k1 = 1 + 0.36 * Math.cos(th), q = C.P(k1 * Math.cos(ph), 0.36 * Math.sin(th), k1 * Math.sin(ph));
      dot(C, q[0], q[1], (6 + (q[2] + 1) * 4) * u * (1 + energy * 0.6), k % 4 === 0, (0.3 + (q[2] + 1) * 0.35) * A);
    }
  }

  // ---- 5. Tesseract (4D cube rotating through the 4th dimension)
  function drawTesseract(C) {
    const { t, cx, cy, R, A, u, amp, energy } = C, a = t * 0.55, b = t * 0.37, s = 0.74 * (1 + amp * 1.5);
    const P = tess.map(([x, y, z, w]) => {
      const x1 = x * Math.cos(a) - w * Math.sin(a), w1 = x * Math.sin(a) + w * Math.cos(a);
      const z1 = z * Math.cos(b) - w1 * Math.sin(b), w2 = z * Math.sin(b) + w1 * Math.cos(b), k = 1.9 / (2.9 - w2);
      const q = C.P(x1 * k * s, y * k * s, z1 * k * s); q.push(w2); return q;
    });
    glow(C, cx, cy, R * 1.3, rgbA, 0.1 * A + energy * 0.12);
    const inner = [], outer = [];
    tessE.forEach(([i, j]) => (P[i][3] + P[j][3] < 0 ? inner : outer).push(edge(P[i], P[j])));
    wire(C, inner, rgbB, 0.18, 0.16, 2); wire(C, outer, rgbA, 0.2, 0.18, 2.4);
    P.forEach((q, i) => dot(C, q[0], q[1], (7 + (q[3] + 1) * 5) * u * (1 + energy * 0.5), q[3] < 0, (0.45 + (q[2] + 1) * 0.3) * A));
  }

  // ---- 6. Reactor (stacked turning rings around a hexagonal core)
  function drawReactor(C) {
    const { g, t, cx, cy, R, A, u, energy, state, level } = C;
    const P = mkProj(C.tiltY * 0.9 + 0.22 * Math.sin(t * 0.35), C.tiltX * 0.9 + 0.18, cx, cy, R);
    glow(C, cx, cy, R * 1.7, rgbA, 0.12 * A + energy * 0.12);
    const layers = [{ r: 1.45, z: -0.3, n: 36, sp: 0.18, c: rgbA }, { r: 1.18, z: 0, n: 24, sp: -0.32, c: rgbB }, { r: 0.9, z: 0.2, n: 12, sp: 0.55, c: rgbA }];
    layers.forEach((L, li) => {
      g.lineWidth = (li === 0 ? 5 : 4) * u; g.lineCap = "butt";
      for (let k = 0; k < L.n; k++) {
        const a0 = (k / L.n) * TAU + t * L.sp * (state === "thinking" ? 4 : 1), a1 = a0 + (TAU / L.n) * 0.72;
        const v = li === 0 ? Math.abs(Math.sin(k * 1.3 + t * (state === "speaking" ? 12 : 2))) * energy : 0.2 + 0.2 * Math.sin(k + t);
        g.strokeStyle = rgba(L.c, (0.2 + v * 0.8) * A); g.beginPath();
        for (let s = 0; s <= 6; s++) { const a = a0 + (a1 - a0) * (s / 6), q = P(Math.cos(a) * L.r, Math.sin(a) * L.r, L.z); s ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); }
        g.stroke();
      }
    });
    [[0.6, 0.3, 1, rgbA], [0.38, -0.5, 0.35, rgbB]].forEach(([r, sp, z, col]) => {
      const pts = Array.from({ length: 6 }, (_, k) => P(Math.cos(k * TAU / 6 + t * sp) * r, Math.sin(k * TAU / 6 + t * sp) * r, z * 0.3));
      g.strokeStyle = rgba(col, 0.85 * A); g.lineWidth = 2.2 * u; g.beginPath(); pts.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath(); g.stroke();
      g.fillStyle = rgba(col, 0.08 * A); g.fill();
      if (r > 0.5) { g.lineWidth = u; pts.forEach((q) => { const o = P((q[0] - cx) / R * 1.45, (q[1] - cy) / R * 1.45, 0.2); g.strokeStyle = rgba(rgbA, 0.25 * A); g.beginPath(); g.moveTo(q[0], q[1]); g.lineTo(o[0], o[1]); g.stroke(); }); }
    });
    glow(C, cx, cy, R * (0.42 + energy * 0.25 + Math.min(0.2, level * 4)), rgbA, 0.7 * A, 0.9 * A);
  }

  // ---- 7. Sound Terrain (a landscape of light that ripples with the voice, a moon above it)
  function drawTerrain(C) {
    const { t, cx, cy, R, A, u, energy, amp } = C, G = 26, P = [];
    for (let i = 0; i < G; i++) {
      const row = [];
      for (let j = 0; j < G; j++) {
        const x = -1.15 + (2.3 * i) / (G - 1), z = -1.15 + (2.3 * j) / (G - 1), d = Math.hypot(x, z);
        const h = 0.12 * Math.sin(x * 2.2 + t * 1.3) * Math.cos(z * 1.8 - t) + (0.22 * energy + amp * 1.6) * Math.sin(d * 7 - t * 8) * Math.exp(-d * 1.2);
        const q = C.P(x, 0.45 - h, z); q.push(h); row.push(q);
      }
      P.push(row);
    }
    const lo = [], hi = [];
    for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
      if (i < G - 1) (P[i][j][3] + P[i + 1][j][3] > 0.08 ? hi : lo).push(edge(P[i][j], P[i + 1][j]));
      if (j < G - 1) (P[i][j][3] + P[i][j + 1][3] > 0.08 ? hi : lo).push(edge(P[i][j], P[i][j + 1]));
    }
    wire(C, lo, rgbA, 0.04, 0.09); wire(C, hi, rgbB, 0.12, 0.16, 1.3);
    const my = -0.55 + 0.05 * Math.sin(t * 1.2), m = C.P(0, my, 0);
    glow(C, m[0], m[1], R * (0.55 + energy * 0.3), rgbA, 0.45 * A, 0.6 * A);
    fibSmall.forEach(([x, y, z], i) => { const q = C.P(x * 0.26, my + y * 0.26, z * 0.26); dot(C, q[0], q[1], (2.5 + (q[2] + 1) * 2.5) * u, i % 5 === 0, (0.3 + (q[2] + 1) * 0.35) * A); });
  }

  // ---- 8. Galaxy
  function drawGalaxy(C) {
    const { t, cx, cy, R, A, u, energy } = C;
    glow(C, cx, cy, R * 1.6, rgbB, 0.1 * A + energy * 0.1);
    for (const s of stars) {
      const a = s.a + t * 0.3 / (0.25 + s.r), q = C.P(Math.cos(a) * s.r, s.y, Math.sin(a) * s.r);
      dot(C, q[0], q[1], (1.6 + (q[2] + 1.4) * 1.6 + s.s * 2) * u * (1 + energy * 0.4), s.b, (0.3 + (q[2] + 1.4) * 0.25) * A);
    }
    glow(C, cx, cy, R * (0.4 + energy * 0.2), rgbA, 0.6 * A, 0.85 * A);
  }

  // ---- 9. Crystal
  function drawCrystal(C) {
    const { g, t, cx, cy, R, A, u, amp, energy } = C;
    const shape = (sc, spin) => {
      const st = 1 + amp * 2.5, top = [0, -1.35 * st * sc, 0], bot = [0, 1.35 * st * sc, 0], ring = [];
      for (let k = 0; k < 6; k++) { const a = k * TAU / 6 + spin; ring.push([Math.cos(a) * 0.75 * sc, 0, Math.sin(a) * 0.75 * sc]); }
      const pr = (v) => C.P(v[0], v[1], v[2]), T = pr(top), Bt = pr(bot), Rg = ring.map(pr), faces = [], segs = [];
      for (let k = 0; k < 6; k++) { const n = (k + 1) % 6; faces.push([T, Rg[k], Rg[n]], [Bt, Rg[k], Rg[n]]); segs.push(edge(T, Rg[k]), edge(Bt, Rg[k]), edge(Rg[k], Rg[n])); }
      return { faces, segs };
    };
    glow(C, cx, cy, R * 1.6, rgbA, 0.1 * A + energy * 0.1);
    [shape(1, 0), shape(0.45, -t * 1.6)].forEach(({ faces, segs }, si) => {
      faces.forEach((f) => { const z = (f[0][2] + f[1][2] + f[2][2]) / 3; g.fillStyle = rgba(si ? rgbB : rgbA, (0.04 + (z + 1) * 0.06) * A); g.beginPath(); g.moveTo(f[0][0], f[0][1]); g.lineTo(f[1][0], f[1][1]); g.lineTo(f[2][0], f[2][1]); g.closePath(); g.fill(); });
      wire(C, segs, si ? rgbB : rgbA, 0.15, 0.18, si ? 1.2 : 1.8);
    });
    glow(C, cx, cy, R * (0.35 + energy * 0.2), rgbA, 0.6 * A, 0.8 * A);
    for (let k = 0; k < 10; k++) { const a = k * TAU / 10 + t * 0.5, q = C.P(Math.cos(a) * 1.3, Math.sin(t * 1.5 + k) * 0.25, Math.sin(a) * 1.3); dot(C, q[0], q[1], (5 + (q[2] + 1) * 3) * u, k % 3 === 0, (0.3 + (q[2] + 1) * 0.3) * A); }
  }

  // ---- 10. Sentinel Eye (it looks at your mouse; dilates when listening; blinks)
  function drawEye(C) {
    const { g, t, cx, cy, R, A, u, energy, state } = C;
    let want = state === "thinking" ? [Math.cos(t * 2) * 0.6, Math.sin(t * 2) * 0.4, 1] : C.preview || C.compact ? [0.25, 0.1, 1] : [ptrX * 0.75, ptrY * 0.6, 1];
    const wl = Math.hypot(...want); want = want.map((v) => v / wl);
    if (C.preview) look = want; else look = look.map((v, i) => v + (want[i] - v) * 0.08);
    const d = look, up = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let e1 = [up[1] * d[2] - up[2] * d[1], up[2] * d[0] - up[0] * d[2], up[0] * d[1] - up[1] * d[0]]; const l1 = Math.hypot(...e1); e1 = e1.map((v) => v / l1);
    const e2 = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]];
    const P = mkProj(0, 0, cx, cy, R);
    if (!C.preview && t > blinkAt) { blinkStart = t; blinkAt = t + 3 + Math.random() * 4; }
    const bx = (t - blinkStart) / 0.2, bf = C.preview || bx >= 1 || bx < 0 ? 1 : Math.abs(1 - 2 * bx);
    const on = (phi, psi) => { const sp = Math.sin(phi), cp = Math.cos(phi), q = P(d[0] * cp + (e1[0] * Math.cos(psi) + e2[0] * Math.sin(psi)) * sp, d[1] * cp + (e1[1] * Math.cos(psi) + e2[1] * Math.sin(psi)) * sp, d[2] * cp + (e1[2] * Math.cos(psi) + e2[2] * Math.sin(psi)) * sp); q[1] = cy + (q[1] - cy) * Math.max(0.04, bf); return q; };
    glow(C, cx, cy, R * 1.7, rgbA, 0.1 * A + energy * 0.08);
    const segs = [];
    [0.9, 1.25, 1.6, 2.0].forEach((phi) => { let prev = null; for (let k = 0; k <= 48; k++) { const q = on(phi, (k / 48) * TAU); if (prev) segs.push(edge(prev, q)); prev = q; } });
    for (let m = 0; m < 12; m++) { let prev = null; for (let k = 0; k <= 16; k++) { const q = on(0.55 + (k / 16) * 2.3, (m / 12) * TAU); if (prev) segs.push(edge(prev, q)); prev = q; } }
    wire(C, segs, rgbA, 0.03, 0.06);
    g.strokeStyle = rgba(rgbA, 0.35 * A); g.lineWidth = 1.5 * u; g.beginPath(); g.ellipse(cx, cy, R * 1.17, R * 1.17 * Math.max(0.04, bf), 0, 0, TAU); g.stroke();
    const iris = 0.52, pup = 0.17 * (1 + energy * 0.7), irisPts = [], pupPts = [];
    for (let k = 0; k < 60; k++) { const psi = (k / 60) * TAU; irisPts.push(on(iris, psi)); pupPts.push(on(pup, psi)); }
    g.fillStyle = rgba(rgbA, 0.12 * A); g.beginPath(); irisPts.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath(); g.fill();
    g.lineWidth = 1.2 * u;
    for (let k = 0; k < 60; k++) { const a = pupPts[k], b = on(iris * 0.96, (k / 60) * TAU + 0.12), v = 0.25 + 0.6 * Math.abs(Math.sin(k * 2.3 + t * (state === "speaking" ? 10 : 1.5))) * (0.3 + energy); g.strokeStyle = rgba(k % 3 ? rgbA : rgbB, v * A); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
    g.strokeStyle = rgba(rgbA, 0.9 * A); g.lineWidth = 2 * u; g.beginPath(); irisPts.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath(); g.stroke();
    g.globalCompositeOperation = "source-over"; g.fillStyle = "rgba(4,6,10,0.85)"; g.beginPath(); pupPts.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath(); g.fill();
    g.globalCompositeOperation = "lighter"; g.strokeStyle = rgba(rgbB, 0.9 * A); g.stroke();
    const c = on(0, 0), hl = on(0.12, 2.3); dot(C, hl[0], hl[1], 10 * u, false, 0.8 * A * bf); dot(C, c[0], c[1], (6 + energy * 10) * u, true, 0.7 * A * bf);
  }

  // ---- extra styles (11-20)
  const rX = (p, a) => [p[0], p[1] * Math.cos(a) - p[2] * Math.sin(a), p[1] * Math.sin(a) + p[2] * Math.cos(a)];
  const rY = (p, a) => [p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], -p[0] * Math.sin(a) + p[2] * Math.cos(a)];
  const rZ = (p, a) => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a), p[2]];
  const holeDisk = Array.from({ length: 760 }, () => ({ r: 1.15 + Math.pow(Math.random(), 1.8) * 1.0, a: Math.random() * TAU, y: gauss() * 0.025, s: Math.random() }));
  const planetRing = Array.from({ length: 900 }, (_, i) => ({ r: i % 3 ? 1.35 + Math.random() * 0.32 : 1.75 + Math.random() * 0.18, a: Math.random() * TAU, s: Math.random() }));
  const planetPts = fib(1100);
  const vortex = Array.from({ length: 720 }, () => ({ h: Math.random(), a: Math.random() * TAU, v: 0.5 + Math.random(), s: Math.random() }));
  const net = (() => {
    const sizes = [5, 8, 8, 5], nodes = [], edges = [];
    sizes.forEach((n, L) => { for (let k = 0; k < n; k++) { const a = (k / n) * TAU + L * 0.4, r = n > 5 ? 0.85 : 0.55; nodes.push({ p: [-1.2 + L * 0.8, Math.cos(a) * r, Math.sin(a) * r], L, act: 0 }); } });
    nodes.forEach((a, i) => nodes.forEach((b, j) => { if (b.L === a.L + 1) edges.push([i, j]); }));
    return { nodes, edges, sig: [] };
  })();
  const lorenz = (() => {
    let x = 0.1, y = 0, z = 0; const out = [];
    for (let i = 0; i < 9000; i++) {
      const dx = 10 * (y - x), dy = x * (28 - z) - y, dz = x * y - (8 / 3) * z;
      x += dx * 0.005; y += dy * 0.005; z += dz * 0.005;
      if (i > 400 && i % 3 === 0) out.push([x / 22, -(z - 25) / 22, y / 22]);
    }
    return out;
  })();
  const knot = Array.from({ length: 300 }, (_, i) => { const s = (i / 300) * TAU; return [(Math.sin(s) + 2 * Math.sin(2 * s)) * 0.36, (Math.cos(s) - 2 * Math.cos(2 * s)) * 0.36, -Math.sin(3 * s) * 0.36]; });
  const tunnelStars = Array.from({ length: 90 }, () => ({ a: Math.random() * TAU, d: Math.random() * 6, s: Math.random() }));

  // ---- 11. Gyroscope (three nested gimbals turning on different axes)
  function drawGyro(C) {
    const { g, t, cx, cy, R, A, u, energy, state } = C, sp = state === "thinking" ? 3 : 1;
    const a0 = t * 0.6 * sp, a1 = t * 0.9 * sp, a2 = t * 1.3 * sp;
    const tf = [(p) => rX(p, a0), (p) => rX(rY(p, a1), a0), (p) => rX(rY(rX(p, a2), a1), a0)];
    glow(C, cx, cy, R * 1.6, rgbA, 0.1 * A + energy * 0.1);
    [1.45, 1.15, 0.88].forEach((r, k) => {
      const segs = [], ticks = [], ring = [];
      for (let i = 0; i <= 72; i++) { const a = (i / 72) * TAU; ring.push(C.P(...tf[k]([Math.cos(a) * r, Math.sin(a) * r, 0]))); }
      for (let i = 0; i < 72; i++) { segs.push(edge(ring[i], ring[i + 1])); if (i % 6 === 0) { const a = (i / 72) * TAU, o = C.P(...tf[k]([Math.cos(a) * (r + 0.09), Math.sin(a) * (r + 0.09), 0])); ticks.push(edge(ring[i], o)); } }
      wire(C, segs, k === 1 ? rgbB : rgbA, 0.15, 0.2, 2.6 - k * 0.4); wire(C, ticks, rgbA, 0.12, 0.15, 1.2);
      [[r, 0, 0], [-r, 0, 0]].forEach((p) => { const q = C.P(...tf[k](p)); dot(C, q[0], q[1], (9 + (q[2] + 1) * 4) * u, k === 1, 0.9 * A); });
    });
    glow(C, cx, cy, R * (0.42 + energy * 0.25), rgbA, 0.65 * A, 0.85 * A);
    fibSmall.forEach(([x, y, z], i) => { const q = C.P(...rY([x * 0.32, y * 0.32, z * 0.32], -t)); dot(C, q[0], q[1], (2.5 + (q[2] + 1) * 2) * u, i % 4 === 0, (0.35 + (q[2] + 1) * 0.3) * A); });
  }

  // ---- 12. Black Hole (accretion disk, lensed halo, photon ring)
  function drawBlackHole(C) {
    const { g, t, cx, cy, R, A, u, energy } = C, P = mkProj(C.tiltY * 0.4 + C.dragYaw * 0.2, 0.16 + C.tiltX * 0.25, cx, cy, R * 0.72);
    const pts = holeDisk.map((d) => { const a = d.a + t * (0.9 + energy) / Math.pow(d.r, 1.5); const q = P(Math.cos(a) * d.r, d.y, Math.sin(a) * d.r); q.push(d); return q; });
    glow(C, cx, cy, R * 1.9, rgbB, 0.1 * A + energy * 0.08);
    const drawDisk = (front) => pts.forEach((q) => { if ((q[2] >= 0) !== front) return; const d = q[3], hot = 1 - (d.r - 1.15); dot(C, q[0], q[1], (2 + hot * 3 + d.s * 2) * u, d.s > 0.75, (0.25 + hot * 0.6) * A); });
    drawDisk(false);
    for (let k = 0; k < 480; k++) {   // light from the far side of the disk, bent up and over the hole
      const a = (k / 480) * TAU + t * 0.3, rr = R * (0.9 + 0.09 * Math.abs(Math.sin(k * 7.1)));
      dot(C, cx + Math.cos(a) * rr * 1.02, cy + Math.sin(a) * rr * 0.98, (2 + Math.abs(Math.sin(k * 3.3)) * 3) * u, k % 5 === 0, (0.3 + 0.55 * Math.max(0, -Math.sin(a))) * A);
    }
    g.globalCompositeOperation = "source-over"; g.fillStyle = "rgba(2,3,6,0.96)"; g.beginPath(); g.arc(cx, cy, R * 0.66, 0, TAU); g.fill();
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = rgba(rgbA, 0.9 * A); g.lineWidth = (2 + energy * 2) * u; g.beginPath(); g.arc(cx, cy, R * 0.69, 0, TAU); g.stroke();
    g.strokeStyle = rgba(rgbA, 0.25 * A); g.lineWidth = 7 * u; g.stroke();
    drawDisk(true);
  }

  // ---- 13. Ringed Planet (banded globe, ring of particles, two moons)
  function drawPlanet(C) {
    const { g, t, cx, cy, R, A, u, energy, amp } = C, P = mkProj(C.rot * 0.5 + C.dragYaw + C.tiltY, 0.3 + C.tiltX * 0.6, cx, cy, R * 0.82);
    const rp = (p) => P(...rZ(p, 0.35));
    const ring = planetRing.map((d) => { const a = d.a + t * 0.12 / d.r; const q = rp([Math.cos(a) * d.r, 0, Math.sin(a) * d.r]); q.push(d); return q; });
    const moons = [0, 1].map((k) => { const a = t * (0.5 - k * 0.2) + k * 2.5, r = 2.4 + k * 0.35; return rp([Math.cos(a) * r, Math.sin(a * 0.7) * 0.25, Math.sin(a) * r]); });
    glow(C, cx, cy, R * 1.7, rgbA, 0.08 * A + energy * 0.08);
    const side = (front) => {
      ring.forEach((q) => { if ((q[2] >= 0) !== front) return; dot(C, q[0], q[1], (2.4 + q[3].s * 2.6) * u, q[3].s > 0.8, (0.35 + (q[2] + 2) * 0.13) * A); });
      moons.forEach((q, k) => { if ((q[2] >= 0) !== front) return; glow(C, q[0], q[1], (10 + k * 4) * u, k ? rgbB : rgbA, 0.7 * A, 0.8 * A); });
    };
    side(false);
    g.globalCompositeOperation = "source-over"; g.fillStyle = "rgba(4,6,10,0.88)"; g.beginPath(); g.arc(cx, cy, R * 0.86, 0, TAU); g.fill(); g.globalCompositeOperation = "lighter";
    planetPts.forEach(([x, y, z], i) => {
      const w = 1 + amp * Math.sin(y * 9 + t * 5), q = rp([x * w, y * w, z * w]); if (q[2] < -0.1) return;
      const band = 0.5 + 0.5 * Math.sin(y * 13 + Math.sin(x * 3) * 0.6);
      dot(C, q[0], q[1], (3 + band * 3.5) * u, band > 0.75, (0.25 + (q[2] + 1) * 0.3 + band * 0.3) * A);
    });
    g.strokeStyle = rgba(rgbA, 0.35 * A); g.lineWidth = 1.5 * u; g.beginPath(); g.arc(cx, cy, R * 0.87, 0, TAU); g.stroke();
    side(true);
  }

  // ---- 14. Quantum Lattice (a cube of points that ripples with the voice)
  function drawLattice(C) {
    const { t, cx, cy, R, A, u, energy, amp } = C, N = 6, P = [], id = (i, j, k) => (i * N + j) * N + k;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const x = -1 + (2 * i) / (N - 1), y = -1 + (2 * j) / (N - 1), z = -1 + (2 * k) / (N - 1), d = Math.hypot(x, y, z);
      const wv = Math.sin(d * 5 - t * 4), push = 1 + (amp * 2 + energy * 0.08) * wv, q = C.P(x * 0.78 * push, y * 0.78 * push, z * 0.78 * push); q.push(wv); P.push(q);
    }
    const segs = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      if (i < N - 1) segs.push(edge(P[id(i, j, k)], P[id(i + 1, j, k)]));
      if (j < N - 1) segs.push(edge(P[id(i, j, k)], P[id(i, j + 1, k)]));
      if (k < N - 1) segs.push(edge(P[id(i, j, k)], P[id(i, j, k + 1)]));
    }
    glow(C, cx, cy, R * 1.5, rgbA, 0.1 * A + energy * 0.1);
    wire(C, segs, rgbA, 0.03, 0.06);
    P.forEach((q, i) => { const c = Math.max(0, q[3]); dot(C, q[0], q[1], (3 + (q[2] + 1) * 2 + c * 6 * (0.4 + energy)) * u, c > 0.8, (0.2 + (q[2] + 1) * 0.25 + c * 0.4) * A); });
  }

  // ---- 15. Spectrum Ring (a circle of 3D equaliser bars with a reflection)
  const specBars = new Float32Array(64);
  function drawSpectrum(C) {
    const { g, t, cx, cy, R, A, u, energy, state } = C;
    glow(C, cx, cy - R * 0.2, R * 1.5, rgbA, 0.1 * A + energy * 0.12);
    const segs = [], refl = [], tops = [];
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * TAU; let want = 0.06 + 0.04 * Math.sin(k * 0.7 + t * 2);
      if (state === "listening" || state === "speaking") want = 0.1 + energy * (0.25 + 0.75 * Math.abs(Math.sin(k * 1.9 + t * 9) * Math.cos(k * 0.37 - t * 4)));
      else if (state === "thinking") want = 0.08 + 0.6 * Math.max(0, Math.cos(a - t * 3)) ** 8;
      specBars[k] = C.preview ? want : specBars[k] + (want - specBars[k]) * 0.25;
      const h = specBars[k] * 1.4, x = Math.cos(a) * 1.25, z = Math.sin(a) * 1.25;
      const b = C.P(x, 0.55, z), tp = C.P(x, 0.55 - h, z), rf = C.P(x, 0.55 + h * 0.5, z);
      segs.push(edge(b, tp)); refl.push(edge(b, rf)); tops.push(tp);
    }
    wire(C, refl, rgbB, 0.03, 0.04, 3); wire(C, segs, rgbA, 0.15, 0.2, 3.4);
    tops.forEach((q, k) => dot(C, q[0], q[1], (5 + (q[2] + 1) * 3) * u, k % 4 === 0, (0.3 + (q[2] + 1) * 0.3) * A));
    const c = C.P(0, -0.15 + 0.06 * Math.sin(t * 1.5), 0);
    glow(C, c[0], c[1], R * (0.45 + energy * 0.25), rgbA, 0.6 * A, 0.8 * A);
    fibSmall.forEach(([x, y, z], i) => { const q = C.P(x * 0.3, -0.15 + y * 0.3, z * 0.3); dot(C, q[0], q[1], (2.5 + (q[2] + 1) * 2) * u, i % 4 === 0, (0.3 + (q[2] + 1) * 0.3) * A); });
  }

  // ---- 16. Trefoil Knot (a glowing tube tied in a knot, pulses running along it)
  function drawKnot(C) {
    const { t, cx, cy, R, A, u, energy, amp } = C, n = knot.length;
    const P = knot.map(([x, y, z], i) => { const w = 1 + amp * 1.8 * Math.sin(i * 0.25 - t * 6); return C.P(x * w, y * w, z * w); });
    glow(C, cx, cy, R * 1.5, rgbB, 0.1 * A + energy * 0.1);
    const segs = P.map((q, i) => edge(q, P[(i + 1) % n]));
    wire(C, segs, rgbB, 0.06, 0.06, 7); wire(C, segs, rgbA, 0.15, 0.2, 2.4);
    for (let p = 0; p < 6; p++) {
      const head = Math.floor((t * 60 * (1 + energy) + p * n / 6) % n);
      for (let k = 0; k < 14; k++) { const q = P[(head - k + n) % n]; dot(C, q[0], q[1], (12 - k * 0.6) * u, p % 2 === 1, (1 - k / 14) * 0.9 * A); }
    }
  }

  // ---- 17. Neural Net (layers of nodes, signals firing along the links)
  function drawNet(C) {
    const { t, cx, cy, R, A, u, energy, state } = C, P = net.nodes.map((nd) => C.P(...nd.p));
    glow(C, cx, cy, R * 1.6, rgbA, 0.08 * A + energy * 0.1);
    wire(C, net.edges.map(([i, j]) => edge(P[i], P[j])), rgbA, 0.03, 0.05);
    if (!C.preview) {
      const rate = state === "thinking" ? 0.6 : state === "speaking" || state === "listening" ? 0.25 + energy * 0.4 : 0.05;
      if (Math.random() < rate) net.sig.push({ e: Math.floor(Math.random() * net.edges.length), f: 0 });
      for (let i = net.sig.length - 1; i >= 0; i--) {
        const s = net.sig[i]; s.f += 0.035;
        if (s.f >= 1) { const to = net.edges[s.e][1]; net.nodes[to].act = 1; net.sig.splice(i, 1);
          const nx = net.edges.map((e, k) => [e, k]).filter(([e]) => e[0] === to); if (nx.length && Math.random() < 0.7) net.sig.push({ e: nx[Math.floor(Math.random() * nx.length)][1], f: 0 }); }
      }
      net.nodes.forEach((nd) => { nd.act *= 0.94; });
    }
    net.sig.forEach((s) => { const [i, j] = net.edges[s.e], a = P[i], b = P[j]; dot(C, a[0] + (b[0] - a[0]) * s.f, a[1] + (b[1] - a[1]) * s.f, 9 * u, s.e % 3 === 0, 0.95 * A); });
    P.forEach((q, i) => { const act = C.preview ? 0.3 * ((i * 7) % 3 === 0) : net.nodes[i].act; dot(C, q[0], q[1], (9 + (q[2] + 1) * 4 + act * 14) * u, net.nodes[i].L % 2 === 1, (0.45 + (q[2] + 1) * 0.2 + act * 0.5) * A); });
  }

  // ---- 18. Wormhole (rings rushing towards you down a winding tunnel)
  function drawWormhole(C) {
    const { g, t, cx, cy, R, A, u, energy, state } = C, sp = (state === "thinking" ? 1.4 : 0.35) + energy * 0.8;
    const off = (d) => [cx + Math.sin(d * 0.6 + t * 0.7) * R * 0.5 / d + C.tiltY * R * 0.6 / d, cy + Math.cos(d * 0.5 + t * 0.5) * R * 0.35 / d + C.tiltX * R * 0.6 / d];
    const far = off(6); glow(C, far[0], far[1], R * 0.8, rgbA, 0.5 * A, 0.7 * A);
    const phase = C.preview ? 0.3 : (t * sp) % 1;
    for (let k = 22; k >= 0; k--) {
      const d = 0.35 + (k + 1 - phase) * 0.28, [x, y] = off(d), r = R * 1.25 / d, fade = Math.min(1, (6.5 - d) / 3) * Math.min(1, (d - 0.35) * 2.5);
      if (r > C.W) continue;
      g.lineWidth = Math.max(0.6, 3.2 / d) * u; g.strokeStyle = rgba(k % 3 === 0 ? rgbB : rgbA, 0.55 * fade * A);
      g.setLineDash([r * 0.35, r * 0.12]); g.lineDashOffset = t * 30 * (k % 2 ? 1 : -1) * u;
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke();
    }
    g.setLineDash([]);
    for (const s of tunnelStars) {
      if (!C.preview) { s.d -= 0.02 * sp * 3; if (s.d < 0.3) { s.d = 6; s.a = Math.random() * TAU; } }
      const [x, y] = off(s.d), r = R * 1.1 / s.d, x2 = x + Math.cos(s.a) * r, y2 = y + Math.sin(s.a) * r;
      dot(C, x2, y2, (2 + 6 / s.d) * u, s.s > 0.7, Math.min(1, (6 - s.d) / 3) * 0.8 * A);
    }
  }

  // ---- 19. Lorenz Attractor (the butterfly of chaos, with a comet tracing it)
  function drawLorenz(C) {
    const { t, cx, cy, R, A, u, energy } = C, n = lorenz.length, P = lorenz.map((p) => C.P(p[0] * 1.15, p[1] * 1.15, p[2] * 1.15));
    glow(C, cx, cy, R * 1.5, rgbB, 0.07 * A + energy * 0.08);
    const segs = []; for (let i = 0; i < n - 1; i += 1) segs.push(edge(P[i], P[i + 1]));
    wire(C, segs, rgbA, 0.04, 0.07);
    const head = Math.floor((t * 160 * (1 + energy * 1.5)) % n);
    for (let k = 0; k < 120; k++) { const q = P[(head - k + n) % n]; dot(C, q[0], q[1], (11 - k * 0.07) * u, k > 60, (1 - k / 120) * A); }
  }

  // ---- 20. Vortex (a funnel of particles spinning up out of the base)
  function drawVortex(C) {
    const { t, cx, cy, R, A, u, energy, amp } = C;
    for (const p of vortex) {
      if (!C.preview) { p.h += 0.0025 * p.v * (1 + energy * 2); if (p.h > 1) { p.h = 0; p.a = Math.random() * TAU; } }
      const r = 0.12 + Math.pow(p.h, 1.6) * 1.15 * (1 + amp * 2 * Math.sin(p.h * 12 - t * 6)), a = p.a + t * (2.6 - p.h * 1.8) * p.v;
      const q = C.P(Math.cos(a) * r, 1.45 - p.h * 2.7, Math.sin(a) * r);
      dot(C, q[0], q[1], (2 + (q[2] + 1) * 2 + p.s * 2) * u, p.s > 0.75, Math.sin(p.h * Math.PI) * (0.35 + (q[2] + 1) * 0.3) * A);
    }
    const top = C.P(0, -1.25, 0); glow(C, top[0], top[1], R * (0.5 + energy * 0.3), rgbA, 0.25 * A, 0.0);
  }

  const HOLOS = [
    { id: "globe", name: "Holo Globe", draw: drawGlobe, base: true },
    { id: "core", name: "Neural Core", draw: drawCore, scale: 1.25, label: false },
    { id: "helix", name: "DNA Helix", draw: drawHelix, base: true, pitch: 0.2 },
    { id: "torus", name: "Warp Torus", draw: drawTorus, pitch: 0.95, scale: 1.05 },
    { id: "tesseract", name: "Tesseract", draw: drawTesseract, scale: 1.1 },
    { id: "reactor", name: "Reactor", draw: drawReactor, spin: false },
    { id: "terrain", name: "Sound Terrain", draw: drawTerrain, pitch: 0.55, scale: 1.1, slow: 0.35 },
    { id: "galaxy", name: "Galaxy", draw: drawGalaxy, pitch: 1.0, scale: 1.25, spin: false },
    { id: "crystal", name: "Crystal", draw: drawCrystal, base: true },
    { id: "eye", name: "Sentinel Eye", draw: drawEye, spin: false, scale: 1.15 },
    { id: "gyro", name: "Gyroscope", draw: drawGyro, scale: 1.05 },
    { id: "blackhole", name: "Black Hole", draw: drawBlackHole, spin: false, scale: 1.1 },
    { id: "planet", name: "Ringed Planet", draw: drawPlanet, spin: false },
    { id: "lattice", name: "Quantum Lattice", draw: drawLattice, scale: 1.05 },
    { id: "spectrum", name: "Spectrum Ring", draw: drawSpectrum, pitch: 0.42, slow: 0.4 },
    { id: "knot", name: "Trefoil Knot", draw: drawKnot, scale: 1.1 },
    { id: "net", name: "Neural Net", draw: drawNet, scale: 1.05, slow: 0.6 },
    { id: "wormhole", name: "Wormhole", draw: drawWormhole, spin: false },
    { id: "lorenz", name: "Lorenz Attractor", draw: drawLorenz, slow: 0.5, scale: 1.1 },
    { id: "vortex", name: "Vortex", draw: drawVortex, base: true, pitch: 0.15 },
  ];
  // characters that were removed: open the hologram from before them, with the voice from before them
  const OLD_CHARS = ["ronin", "pari", "av-zoro", "av-pari", "nyra"];
  const holoWas = localStorage.getItem("altron_holo");
  if (OLD_CHARS.includes(holoWas)) localStorage.setItem("altron_holo", localStorage.getItem("altron_holo_before_avatar") || "globe");
  localStorage.removeItem("altron_holo_before_avatar");
  let holoIdx = Math.max(0, HOLOS.findIndex((h) => h.id === localStorage.getItem("altron_holo")));
  if (OLD_CHARS.includes(holoWas)) {
    const waitS = () => (S ? linkHoloVoice({ voice: (voicePrefs.en || "").replace(/^hd:/, "") }, HOLOS[holoIdx], true) : setTimeout(waitS, 300));
    setTimeout(waitS, 300);
  }
  function setHolo(i) {
    const prev = HOLOS[holoIdx];
    holoIdx = ((i % HOLOS.length) + HOLOS.length) % HOLOS.length;
    localStorage.setItem("altron_holo", HOLOS[holoIdx].id);
    const voiced = linkHoloVoice(prev, HOLOS[holoIdx]);
    toast("Hologram: " + HOLOS[holoIdx].name + (voiced ? " · voice matched" : ""));
  }
  // character holograms bring their own voice (and Hindi gender); leaving them puts the old voice back
  const HOLO_SAVED = "altron_voice_before_holo";
  function linkHoloVoice(prev, H, quiet) {
    const have = (id) => (S?.neural_voices || []).some((v) => v.id === id);
    let saved = null; try { saved = JSON.parse(localStorage.getItem(HOLO_SAVED) || "null"); } catch {}
    if (H.voice && have(H.voice)) {
      if (!saved) localStorage.setItem(HOLO_SAVED, JSON.stringify({ prefs: { ...voicePrefs }, gender: S?.settings?.ai_gender || "" }));
      voicePrefs = { ...voicePrefs, mode: "offline", en: "hd:" + H.voice, hi: "hd:" + H.voice }; saveVoicePrefs();
      api("/api/settings", { body: { ai_gender: H.gender || "" } }).then((r) => { S = r; }).catch(() => {});
      if (!$("#drawer").hidden) renderSettings();
      if (!quiet && S?.settings?.speak_replies !== false) {
        const line = H.greet ? H.greet() : H.gender === "female" ? `Main ${AI()} hoon. Bolo, kya karna hai?` : `Main ${AI()} hoon. Bolo, kya karna hai?`;
        stopSpeaking(); enqueue((gen) => piperSay(line, H.voice, voicePrefs.rate || 1, gen));
      }
      return true;
    }
    if (prev?.voice && saved) {
      if ((voicePrefs.en || "") === "hd:" + prev.voice) { voicePrefs = saved.prefs; saveVoicePrefs(); }   // keep a voice they picked by hand
      localStorage.removeItem(HOLO_SAVED);
      api("/api/settings", { body: { ai_gender: saved.gender || "" } }).then((r) => { S = r; }).catch(() => {});
      if (!$("#drawer").hidden) renderSettings();
    }
    return false;
  }

  // one frame of one style into any canvas
  function paint(g, W, idx, o) {
    const H = HOLOS[idx], compact = !!o.compact, based = H.base && !compact, u = o.preview ? Math.max(W / 640, 0.75) : W / 640;
    const cx = W / 2, cy = based ? W * 0.43 : W / 2, R = W * (compact ? 0.3 : 0.225) * (o.sleeping ? 0.95 : 1) * (compact ? 1 : H.scale || 1);
    const yaw = (H.spin === false ? 0 : o.rot * (H.slow || 1)) + o.dragYaw + o.tiltY, pitch = (H.pitch ?? 0.32) + o.tiltX + 0.05 * Math.sin(o.t * 0.4);
    const C = { g, W, u, cx, cy, R, compact, ...o, A: o.hud * o.flick, P: mkProj(yaw, pitch, cx, cy, R) };
    g.clearRect(0, 0, W, W);
    g.globalCompositeOperation = "lighter";
    if (based) drawBase(C);
    H.draw(C);
    g.globalAlpha = 1; g.globalCompositeOperation = "source-over";
    if (!compact && !o.preview && H.label !== false) {
      const word = { idle: "ONLINE", sleeping: "STANDBY", listening: "LISTENING", thinking: "PROCESSING", speaking: "SPEAKING" }[o.state] || "ONLINE";
      g.font = `600 ${11 * u}px ui-monospace, Menlo, monospace`; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = rgba(rgbA, 0.6 * o.hud); g.fillText((AI().toUpperCase() + "  ·  " + word).split("").join(" "), cx, W * 0.935);
    }
    if (!compact) {   // hologram scanlines: cut thin moving gaps into everything drawn
      if (!scan || scanU !== Math.round(u * 4)) {
        scanU = Math.round(u * 4);
        const c = document.createElement("canvas"); c.width = 4; c.height = Math.max(3, Math.round(3 * u));
        const sg = c.getContext("2d"); sg.fillStyle = "#000"; sg.fillRect(0, 0, 4, Math.max(1, Math.round(u)));
        scan = g.createPattern(c, "repeat");
      }
      g.globalCompositeOperation = "destination-out"; g.globalAlpha = 0.3;
      g.save(); g.translate(0, (o.t * 12 * u) % (3 * u)); g.fillStyle = scan; g.fillRect(0, -6 * u, W, W + 12 * u); g.restore();
      g.globalAlpha = 1; g.globalCompositeOperation = "source-over";
    }
  }
  // live loop
  let rot = 0, amp = 0, energy = 0, hud = 0, flick = 1, t0 = performance.now(), lastState = "";
  let yawV = 0, dragYaw = 0, ptrX = 0, ptrY = 0, tiltX = 0, tiltY = 0;
  function fit() {
    const d = Math.min(2, window.devicePixelRatio || 1), w = Math.round(cv.clientWidth * d) || 640;
    if (cv.width !== w) { cv.width = w; cv.height = w; }
  }
  window.addEventListener("resize", fit);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.addEventListener("pointermove", (e) => { ptrX = (e.clientX / innerWidth) * 2 - 1; ptrY = (e.clientY / innerHeight) * 2 - 1; });
  let dragging = false, lastX = 0;
  cv.addEventListener("pointerdown", (e) => { dragging = true; lastX = e.clientX; });
  window.addEventListener("pointermove", (e) => { if (dragging) { yawV = (e.clientX - lastX) * 0.012; dragYaw += yawV; lastX = e.clientX; } });
  window.addEventListener("pointerup", () => { dragging = false; });
  window.addEventListener("keydown", (e) => {
    if ((e.key === "h" || e.key === "H") && !e.metaKey && !e.ctrlKey && !e.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) setHolo(holoIdx + (e.shiftKey ? -1 : 1));
  });

  function frame(now) {
    if (document.body.classList.contains("no-holo") && !document.body.classList.contains("face")) { requestAnimationFrame(frame); return; }
    const t = (now - t0) / 1000;
    if (document.body.dataset.persona !== lastPersona) { lastPersona = document.body.dataset.persona; loadColors() }
    fit();
    const sleeping = state === "sleeping" || !isActive;
    if (state !== lastState) { if (state === "listening" || state === "speaking") ripples.push(0); flick = 0.55; lastState = state; }
    let target = 0.015, speed = 0.18, en = 0.08;
    if (state === "listening") { target = 0.04 + Math.min(0.32, level * 7); speed = 0.3; en = 0.25 + Math.min(1, level * 16); }
    else if (state === "thinking") { target = 0.05; speed = 1.6; en = 0.45; }
    else if (state === "speaking") { const sp = Math.abs(Math.sin(t * 9)) * Math.abs(Math.sin(t * 3.1)); target = 0.06 + 0.12 * sp; speed = 0.4; en = 0.45 + 0.55 * sp; }
    else if (sleeping) { target = 0.005; speed = 0.06; en = 0.02; }
    if (reduced) speed *= 0.2;
    amp += (target - amp) * 0.15; energy += (en - energy) * 0.12; hud += ((sleeping ? 0.35 : 1) - hud) * 0.05;
    flick += (1 - flick) * 0.08; if (!sleeping && Math.random() < 0.004) flick = 0.7;
    if (!dragging) { dragYaw += yawV; yawV *= 0.95; }
    rot += speed * 0.016;
    const compact = cv.clientWidth < 160;
    tiltX += ((compact ? 0 : ptrY * 0.25) - tiltX) * 0.05; tiltY += ((compact ? 0 : ptrX * 0.4) - tiltY) * 0.05;
    if ((state === "listening" || state === "speaking") && Math.random() < 0.02 + energy * 0.04) ripples.push(0);
    paint(g2, cv.width, holoIdx, { t, rot, dragYaw, tiltX, tiltY, hud, flick, energy, amp, level, state, sleeping, compact });
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------------------------------------------------------------- Zoro calls (friends who also run Zoro)
  // Every install has a permanent secret key (ZR-XXXX-XXXX-XXXX). PeerJS's free server only introduces two
  // laptops; the voice and the texts then go directly between them, encrypted by WebRTC. The address book is
  // kept in data/friends.json (tools/friends.py); this part does the networking, the ringing and the call box.
  // A peer's id is a hash of its key, so the server never sees keys, and a caller has to know your key.
  const ICE = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }, { urls: "stun:global.stun.twilio.com:3478" }];
  let peer = null, peerState = "off", peerKey = "", retryT = null, showKey = false, chatWith = null;
  const links = new Map();      // peer id -> { conn, key, name, ok, pending, waiters }
  const online = new Set();     // keys of friends with a live link
  const pidCache = new Map();
  let call = null;              // the current call (one at a time)
  const FD = () => S?.friends || { key: "", name: "", friends: [], incoming: [], outgoing: [], messages: {}, calls: [] };
  const normKey = (k) => { let s = String(k || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); if (s.startsWith("ZR") && s.length === 14) s = s.slice(2); return s.length === 12 ? `ZR-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : null; };
  const friendOf = (key) => FD().friends.find((f) => f.key === key);
  const callDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  async function pidOf(key) {
    if (pidCache.has(key)) return pidCache.get(key);
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("zoro-call:" + key));
    const id = "zoro-" + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
    pidCache.set(key, id); return id;
  }
  async function fapi(body) {
    const r = await api("/api/friends", { body });
    if (S && r && r.key) { S.friends = r; renderCalls(); }
    return r;
  }
  function notifyMe(title, text) { if (document.hidden) api("/api/friends", { body: { action: "notify", title, text } }).catch(() => {}); }

  // ---- the connection to the PeerJS server
  function peerOptions() {
    const o = { debug: 0, config: { iceServers: ICE } }, srv = FD().server;
    if (srv) { try { const u = new URL(srv); o.host = u.hostname; o.port = +(u.port || (u.protocol === "https:" ? 443 : 80)); o.path = u.pathname || "/"; o.secure = u.protocol === "https:"; } catch {} }
    return o;
  }
  async function startPeer() {
    if (!window.Peer || !S?.friends?.key || !isActive) return;
    if (peer && !peer.destroyed && peerKey === S.friends.key) return;
    stopPeer();
    peerKey = S.friends.key; peerState = "connecting"; paintPeer();
    const p = new Peer(await pidOf(peerKey), peerOptions());
    peer = p;
    p.on("open", () => { if (peer !== p) return; peerState = "online"; paintPeer(); syncFriends(); });
    p.on("connection", (conn) => { if (peer === p) setupLink(conn); });
    p.on("call", (media) => { if (peer === p) incomingCall(media); });
    p.on("disconnected", () => {
      if (peer !== p || p.destroyed) return;
      peerState = "connecting"; paintPeer();
      clearTimeout(retryT); retryT = setTimeout(() => { if (peer === p && !p.destroyed) { try { p.reconnect(); } catch {} } }, 3000);
    });
    p.on("error", (e) => {
      if (peer !== p) return;
      if (e.type === "peer-unavailable") { const id = (String(e.message).match(/zoro-[0-9a-f]+/) || [])[0]; if (id) peerUnavailable(id); return; }
      if (e.type === "unavailable-id") { peerState = "taken"; paintPeer(); return; }
      if (["network", "server-error", "socket-error", "socket-closed"].includes(e.type)) {
        peerState = "offline"; paintPeer();
        clearTimeout(retryT); retryT = setTimeout(() => { if (peer === p) { stopPeer(); startPeer(); } }, 15000);
      }
    });
  }
  function stopPeer() {
    clearTimeout(retryT);
    if (call) endCall();
    if (peer) { try { peer.destroy(); } catch {} }
    peer = null; links.clear(); online.clear(); peerState = "off"; paintPeer();
  }
  function syncFriends() {   // presence: keep a link to every friend, and retry requests that weren't delivered yet
    if (peerState !== "online") return;
    for (const f of FD().friends) if (!online.has(f.key)) linkTo(f.key);
    for (const r of FD().outgoing) linkTo(r.key);
  }
  setInterval(syncFriends, 60000);

  // ---- data links: hello (who I am), friend requests, texts, call control
  async function linkTo(key) {
    if (!peer || peerState !== "online") return null;
    const pid = await pidOf(key), old = links.get(pid);
    if (old && (old.pending || old.conn.open)) return old;
    return setupLink(peer.connect(pid, { reliable: true, serialization: "json" }), key);
  }
  function setupLink(conn, key) {
    const l = { conn, key: key || null, name: "", ok: false, pending: true, waiters: [] };
    links.set(conn.peer, l);
    conn.on("open", () => { l.pending = false; conn.send({ t: "hello", key: FD().key, name: FD().name }); });
    conn.on("data", (m) => onLinkData(l, m));
    conn.on("close", () => {
      if (links.get(conn.peer) === l) links.delete(conn.peer);
      if (l.key && ![...links.values()].some((x) => x.key === l.key && x.ok)) { online.delete(l.key); paintFriends(); }
    });
    conn.on("error", () => {});
    setTimeout(() => { if (l.pending) { try { conn.close(); } catch {} if (links.get(conn.peer) === l) links.delete(conn.peer); } }, 20000);
    return l;
  }
  function linkSend(l, m) { if (!l) return; if (l.ok && l.conn.open) l.conn.send(m); else l.waiters.push(m); }
  async function sendTo(key, m) { linkSend(await linkTo(key), m); }
  function peerUnavailable(pid) {
    const l = links.get(pid); if (l && l.pending) links.delete(pid);
    const m = call && [...call.members.values()].find((x) => x.pid === pid && x.state !== "talking");
    if (m) removeMember(m.key, `${m.name} is offline right now`);
  }
  async function onLinkData(l, m) {
    if (!m || typeof m !== "object") return;
    if (m.t === "hello") {
      const key = normKey(m.key);
      if (!key || (await pidOf(key)) !== l.conn.peer) { try { l.conn.close(); } catch {} return; }   // must own the key it claims
      l.key = key; l.name = String(m.name || "Someone").slice(0, 40); l.ok = true;
      if (friendOf(key)) { online.add(key); paintFriends(); l.conn.send({ t: "accept", name: FD().name }); flushMessages(key, l); }
      else if (FD().outgoing.some((r) => r.key === key)) l.conn.send({ t: "req", name: FD().name });
      l.waiters.splice(0).forEach((x) => l.conn.send(x));
      return;
    }
    if (!l.ok) return;
    const key = l.key, f = friendOf(key);
    try {
      if (m.t === "req" && !f) {
        if (FD().outgoing.some((r) => r.key === key)) {          // we both asked: friends now
          await fapi({ action: "friend_added", key, name: l.name }); l.conn.send({ t: "accept", name: FD().name });
          online.add(key); toast(`${l.name} is now your Zoro friend`);
        } else if (!FD().incoming.some((r) => r.key === key)) {
          await fapi({ action: "request_in", key, name: l.name });
          toast(`👋 ${l.name} sent you a Zoro friend request (Calls tab)`, 6000); notifyMe("Zoro friend request", `${l.name} wants to be your Zoro friend`);
        }
      } else if (m.t === "accept" && !f && FD().outgoing.some((r) => r.key === key)) {
        await fapi({ action: "friend_added", key, name: l.name }); online.add(key); paintFriends();
        toast(`🎉 ${l.name} accepted your friend request`, 5000); flushMessages(key, l);
      } else if (m.t === "msg" && f) {
        const text = String(m.text || "").slice(0, 2000);
        await fapi({ action: "message", key, from: "them", id: m.id, text, delivered: true });
        l.conn.send({ t: "ack", id: m.id });
        const viewing = popOpen && chatWith === key;
        if (!viewing) { unread[key] = (unread[key] || 0) + 1; renderCalls(); }
        if (!viewing || document.hidden) { toast(`💬 ${f.name}: ${text.slice(0, 90)}`, 6000); notifyMe(`Message from ${f.name}`, text.slice(0, 120)); }
      } else if (m.t === "ack") {
        await fapi({ action: "delivered", key, id: m.id });
      } else if (["hangup", "decline", "busy", "member", "peers", "screen-off"].includes(m.t)) {
        onRoomData(key, m);
      }
    } catch (e) { console.warn("zoro link:", e.message); }
  }
  function flushMessages(key, l) {
    for (const m of FD().messages[key] || []) if (m.from === "me" && !m.delivered) linkSend(l, { t: "msg", id: m.id, text: m.text });
  }
  async function sendMessage(key, text) {
    text = String(text || "").trim(); if (!text) return;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await fapi({ action: "message", key, from: "me", id, text, delivered: false });
    sendTo(key, { t: "msg", id, text });
  }

  // ---- calls: a call is a small room (you + up to 4 others). Everyone in it is connected to everyone else
  // directly (a mesh), so no media server is needed. Whoever joins last dials the people already talking.
  // Screen sharing is a separate one-way video call (with the shared tab's / screen's sound) to every member.
  const MAX_OTHERS = 4;
  const getCallMic = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const newRoom = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const talkingMembers = () => (call ? [...call.members.values()].filter((m) => m.state === "talking") : []);
  async function startCall(key, name) {
    key = normKey(key);
    if (!key) { toast("That isn't a Zoro call key"); return; }
    if (key === FD().key) { toast("That's your own key"); return; }
    if (call && call.state === "talking") { addToCall(key, name); return; }
    if (call) { toast("You're already on a call"); return; }
    if (!peer || peerState !== "online") { toast(peerState === "taken" ? "Your key is online in another window: call from there" : "Zoro calls are still connecting. Try again in a moment."); startPeer(); return; }
    let local; try { local = await getCallMic(); } catch { toast("Microphone blocked. Allow it in the browser's site settings.", 5000); return; }
    name = name || friendOf(key)?.name || key;
    beginCall({ key, name, room: newRoom(), dir: "out", local, state: "calling" });
    dialMember(key, name);
  }
  function beginCall(c) {
    call = { muted: false, started: 0, members: new Map(), expect: new Map(), names: [c.name], screen: null, viewing: null, picking: false, ...c };
    inCall = true;
    stopSpeaking(); if (capturing) { capturing = false; seg = []; }
    showCallBox(); ringtone(c.dir === "in" ? "ring" : "back");
  }
  // ring someone (invite) or, with join, connect to someone already in the room (they pick up by themselves)
  async function dialMember(key, name, join = false) {
    if (!call || call.members.has(key) || key === FD().key) return;
    const pid = await pidOf(key);
    if (!call) return;
    const m = { key, name: name || friendOf(key)?.name || key, pid, state: join ? "connecting" : "calling" };
    call.members.set(key, m);
    if (!call.names.includes(m.name)) call.names.push(m.name);
    linkTo(key);   // the data link carries hang-up / decline / busy and the room's news
    const others = talkingMembers().filter((x) => x.key !== key).map((x) => x.name);
    attachMember(m, peer.call(pid, call.local, { metadata: { key: FD().key, name: FD().name, room: call.room, join, with: others } }));
    m.noAnswer = setTimeout(() => { if (call && call.members.get(key) === m && m.state !== "talking") removeMember(key, join ? `Couldn't connect to ${m.name}` : `${m.name} didn't answer`); }, join ? 25000 : 45000);
    renderCalls();
  }
  async function addToCall(key, name) {
    if (!call || call.state !== "talking") return;
    key = normKey(key); if (!key) return;
    if (call.members.has(key)) { toast("They're already in this call"); return; }
    if (call.members.size >= MAX_OTHERS) { toast(`A Zoro call can have ${MAX_OTHERS + 1} people at most`); return; }
    name = name || friendOf(key)?.name || key;
    for (const x of talkingMembers()) sendTo(x.key, { t: "member", room: call.room, key, name });   // they'll let the newcomer in
    call.picking = false;
    dialMember(key, name);
    toast(`Calling ${name}…`);
  }
  function attachMember(m, media) {
    m.media = media;
    media.on("stream", (remote) => {
      if (!call || call.members.get(m.key) !== m || m.media !== media) return;
      clearTimeout(m.noAnswer);
      if (!m.audio) { m.audio = new Audio(); m.audio.autoplay = true; }
      m.audio.srcObject = remote; m.audio.play().catch(() => {});
      const fresh = m.state !== "talking"; m.state = "talking";
      if (!call.started) { ringtone(null); clearTimeout(call.noAnswer); call.started = Date.now(); call.state = "talking"; call.timer = setInterval(tickCall, 1000); }
      if (fresh) {
        // tell the newcomer who else is here (it dials them), and tell them about the newcomer
        const others = talkingMembers().filter((x) => x.key !== m.key);
        if (others.length) sendTo(m.key, { t: "peers", room: call.room, list: others.map((x) => ({ key: x.key, name: x.name })) });
        if (call.screen) shareTo(m);
        if (call.members.size > 1) toast(`${m.name} joined the call`);
      }
      renderCalls(); paintTop();
    });
    media.on("close", () => { if (call && call.members.get(m.key) === m && m.media === media) removeMember(m.key); });
    media.on("error", () => { if (call && call.members.get(m.key) === m && m.media === media) removeMember(m.key, m.state === "talking" ? `${m.name}'s line dropped` : null); });
    const watch = (n = 0) => {
      const pc = media.peerConnection; if (!pc) { if (n < 50) setTimeout(() => watch(n + 1), 200); return; }
      pc.addEventListener("iceconnectionstatechange", () => {
        if (pc.iceConnectionState === "failed" && call && call.members.get(m.key) === m)
          removeMember(m.key, m.state === "talking" ? `${m.name}'s line dropped` : `Couldn't connect to ${m.name}: one of the networks blocks direct calls`);
      });
    };
    watch();
  }
  function removeMember(key, msg) {
    if (!call) return;
    const m = call.members.get(key); if (!m) return;
    call.members.delete(key);
    clearTimeout(m.noAnswer);
    try { m.media?.close(); } catch {}
    if (m.audio) m.audio.srcObject = null;
    const sc = call.screen?.calls.get(key); if (sc) { try { sc.close(); } catch {} call.screen.calls.delete(key); }
    if (call.viewing?.key === key) closeViewer();
    if (!call.members.size) { endCall(msg); return; }
    toast(msg || `${m.name} left the call`, 4000);
    renderCalls(); paintTop();
  }
  async function incomingCall(media) {
    const md = media.metadata || {}, key = normKey(md.key);
    if (!key || (await pidOf(key)) !== media.peer) { try { media.close(); } catch {} return; }
    if (md.kind === "screen") { incomingScreen(media, key); return; }
    // someone joining the room I'm in: pick up by myself
    if (call && md.room && md.room === call.room && (call.expect.has(key) || call.members.has(key)) && call.state === "talking") {
      if (call.members.has(key)) { const old = call.members.get(key); if (old.state === "talking") { try { media.close(); } catch {} return; } removeMember(key); if (!call) return; }
      const m = { key, name: call.expect.get(key) || String(md.name || key).slice(0, 40), pid: media.peer, state: "connecting" };
      call.members.set(key, m); if (!call.names.includes(m.name)) call.names.push(m.name);
      linkTo(key); attachMember(m, media); media.answer(call.local);
      m.noAnswer = setTimeout(() => { if (call && call.members.get(key) === m && m.state !== "talking") removeMember(key, `Couldn't connect to ${m.name}`); }, 25000);
      renderCalls(); return;
    }
    const f = friendOf(key);
    const name = f?.name || String(md.name || "Someone").slice(0, 40);
    if (call || md.join) { sendTo(key, { t: "busy", room: md.room }); try { media.close(); } catch {} if (!md.join) fapi({ action: "call_log", key, name, dir: "in", missed: true }).catch(() => {}); return; }
    if (!f && !FD().allow_unknown) { try { media.close(); } catch {} return; }
    const withNames = (Array.isArray(md.with) ? md.with : []).map((x) => String(x).slice(0, 40)).slice(0, MAX_OTHERS);
    beginCall({ key, name, stranger: !f, dir: "in", state: "ringing", pending: media, room: String(md.room || newRoom()).slice(0, 40), withNames });
    linkTo(key);
    notifyMe("Incoming Zoro call", `${name} is calling you` + (withNames.length ? ` (with ${withNames.join(", ")})` : ""));
    if (!document.hidden) toast(`📞 ${name} is calling…`, 4000);
    call.noAnswer = setTimeout(() => { if (call && call.state === "ringing") endCall(); }, 45000);
    media.on("close", () => { if (call && call.pending === media && call.state === "ringing") endCall(); });
  }
  async function answerCall() {
    if (!call || call.state !== "ringing") return;
    let local; try { local = await getCallMic(); } catch { toast("Microphone blocked. Allow it in the browser's site settings.", 5000); declineCall(); return; }
    if (!call || call.state !== "ringing") { local.getTracks().forEach((t) => t.stop()); return; }
    call.local = local; call.state = "connecting"; ringtone(null); clearTimeout(call.noAnswer);
    const media = call.pending;
    const m = { key: call.key, name: call.name, pid: media.peer, state: "connecting" };
    call.members.set(m.key, m);
    attachMember(m, media); media.answer(local);
    m.noAnswer = setTimeout(() => { if (call && call.members.get(m.key) === m && m.state !== "talking") removeMember(m.key, "Couldn't connect the call"); }, 30000);
    renderCalls();
  }
  function declineCall() { if (!call) return; sendTo(call.key, { t: "decline", room: call.room }); call.declined = true; endCall(); }
  function hangUp() {
    if (!call) return;
    if (call.state === "ringing") return declineCall();
    for (const m of call.members.values()) sendTo(m.key, { t: "hangup", room: call.room });
    endCall();
  }
  function toggleCallMute() { if (!call?.local) return; call.muted = !call.muted; call.local.getAudioTracks().forEach((t) => { t.enabled = !call.muted; }); renderCalls(); }
  function endCall(msg) {
    if (!call) return;
    const c = call; call = null; inCall = false;
    clearTimeout(c.noAnswer); clearInterval(c.timer); ringtone(null);
    for (const m of c.members.values()) { clearTimeout(m.noAnswer); try { m.media?.close(); } catch {} if (m.audio) m.audio.srcObject = null; }
    try { if (c.pending && ![...c.members.values()].some((m) => m.media === c.pending)) c.pending.close(); } catch {}
    stopShare(c, true); closeViewer(c);
    c.local?.getTracks().forEach((t) => t.stop());
    const secs = c.started ? Math.round((Date.now() - c.started) / 1000) : 0;
    const name = c.names.length > 1 ? c.names.slice(0, 4).join(", ") : c.name;
    fapi({ action: "call_log", key: c.key, name, dir: c.dir, secs, declined: !!c.declined, missed: c.dir === "in" && !c.started && !c.declined }).catch(() => {});
    paintTop(); if (autoOpened) openPop(false); else renderCalls();
    toast(msg || (secs ? `Call ended · ${callDur(secs)}` : c.dir === "in" && !c.declined ? `Missed call from ${c.name}` : "Call ended"), 4000);
    if (wakeOn && state === "idle" && !micMuted) setState("sleeping");
  }
  // room news over the data links
  function onRoomData(key, m) {
    if (!call || (m.room && m.room !== call.room)) return;
    const mem = call.members.get(key);
    if (m.t === "member" && mem && mem.state === "talking") {
      const nk = normKey(m.key); if (!nk || nk === FD().key) return;
      call.expect.set(nk, String(m.name || nk).slice(0, 40)); linkTo(nk);
    } else if (m.t === "peers" && mem && mem.state === "talking") {
      for (const x of (Array.isArray(m.list) ? m.list : []).slice(0, MAX_OTHERS)) {
        const nk = normKey(x.key); if (!nk || nk === FD().key || call.members.has(nk)) continue;
        call.expect.set(nk, String(x.name || nk).slice(0, 40)); dialMember(nk, String(x.name || nk).slice(0, 40), true);
      }
    } else if (m.t === "screen-off" && call.viewing?.key === key) closeViewer();
    else if (["hangup", "decline", "busy"].includes(m.t)) {
      if (!mem && !(call.state === "ringing" && call.key === key)) return;
      if (call.state === "ringing" && call.key === key) { endCall(); return; }   // the caller gave up
      if (m.t === "decline" && call.members.size === 1) call.declined = true;
      removeMember(key, m.t === "busy" ? `${mem.name} is on another call` : m.t === "decline" ? `${mem.name} can't talk right now` : null);
    }
  }

  // ---- screen sharing
  const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;
  async function startShare() {
    if (!call || call.state !== "talking" || call.screen) return;
    if (!canShare()) { toast("This browser can't share the screen"); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: true, systemAudio: "include", selfBrowserSurface: "exclude" });
    } catch (e) { if (e && e.name !== "NotAllowedError") toast("Couldn't share the screen: " + e.message); return; }
    if (!call || call.state !== "talking") { stream.getTracks().forEach((t) => t.stop()); return; }
    call.screen = { stream, calls: new Map() };
    const v = stream.getVideoTracks()[0]; if (v) { v.contentHint = "detail"; v.addEventListener("ended", () => stopShare()); }
    talkingMembers().forEach(shareTo);
    toast(stream.getAudioTracks().length ? "Sharing your screen with sound" : "Sharing your screen (no sound: pick a tab or the whole screen and turn on “Share audio”)", 6000);
    renderCalls();
  }
  function shareTo(m) {
    if (!call?.screen || call.screen.calls.has(m.key)) return;
    const sc = peer.call(m.pid, call.screen.stream, { metadata: { key: FD().key, name: FD().name, room: call.room, kind: "screen" } });
    call.screen.calls.set(m.key, sc);
    sc.on("close", () => { if (call?.screen?.calls.get(m.key) === sc) call.screen.calls.delete(m.key); });
    sc.on("error", () => {});
  }
  function stopShare(c = call, quiet = false) {
    if (!c?.screen) return;
    const s = c.screen; c.screen = null;
    s.stream.getTracks().forEach((t) => t.stop());
    for (const [k, sc] of s.calls) { try { sc.close(); } catch {} if (!quiet) sendTo(k, { t: "screen-off", room: c.room }); }
    if (!quiet) { toast("Stopped sharing your screen"); renderCalls(); }
  }
  function incomingScreen(media, key) {
    const md = media.metadata || {};
    const m = call?.members.get(key);
    if (!call || md.room !== call.room || !m || m.state !== "talking") { try { media.close(); } catch {} return; }
    media.on("stream", (stream) => { if (call && call.members.get(key) === m) openViewer(key, m.name, media, stream); });
    media.on("close", () => { if (call?.viewing?.media === media) closeViewer(); });
    media.on("error", () => {});
    media.answer();   // watch only: nothing is sent back
  }
  const viewer = document.createElement("div");
  viewer.className = "screen-view"; viewer.hidden = true;
  viewer.innerHTML = `<div class="sv-bar"><i class="sv-live"></i><b class="sv-name"></b><span class="sv-sp"></span>
      <button type="button" class="sv-b" data-sv="size" title="Make it small / big"></button>
      <button type="button" class="sv-b" data-sv="full" title="Full screen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>
    <video class="sv-video" autoplay playsinline></video>`;
  document.body.appendChild(viewer);
  const svVideo = viewer.querySelector("video");
  const SV_SMALL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
  const SV_BIG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
  function paintViewerSize() { viewer.querySelector('[data-sv="size"]').innerHTML = viewer.classList.contains("mini") ? SV_BIG : SV_SMALL; }
  function openViewer(key, name, media, stream) {
    if (!call) return;
    call.viewing = { key, media, stream };
    viewer.querySelector(".sv-name").textContent = `${name}'s screen`;
    svVideo.srcObject = stream; svVideo.play().catch(() => {});
    viewer.classList.remove("mini"); paintViewerSize(); viewer.hidden = false;
    toast(`${name} is sharing their screen`, 3500);
    if (popOpen && !callPop.matches(":hover") && !callWrap.matches(":hover") && call.state === "talking") openPop(false);   // don't cover the screen
    else renderCalls();
  }
  function closeViewer(c = call) {
    if (document.fullscreenElement === viewer) document.exitFullscreen().catch(() => {});
    if (c?.viewing) { try { c.viewing.media.close(); } catch {} c.viewing = null; }
    svVideo.srcObject = null; viewer.hidden = true;
    if (c && c === call) renderCalls();
  }
  viewer.addEventListener("click", (e) => {
    const b = e.target.closest("[data-sv]");
    if (!b) { if (viewer.classList.contains("mini")) { viewer.classList.remove("mini"); paintViewerSize(); } return; }
    if (b.dataset.sv === "size") { viewer.classList.toggle("mini"); paintViewerSize(); renderCalls(); }
    else if (b.dataset.sv === "full") { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else viewer.requestFullscreen?.().catch(() => {}); }
  });
  let ringT = null;
  function ringtone(kind) {   // ring = incoming (two quick tones), back = outgoing ringback (soft, long)
    clearInterval(ringT); ringT = null; if (!kind) return;
    const tone = () => {
      try {
        const c = audioCtx(), t0 = c.currentTime;
        (kind === "ring" ? [[0, 0.35, 880], [0.45, 0.35, 660]] : [[0, 1.0, 440]]).forEach(([at, len, hz]) => {
          const o = c.createOscillator(), g = c.createGain(); o.frequency.value = hz; o.type = "sine";
          g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(kind === "ring" ? 0.18 : 0.06, t0 + at + 0.03); g.gain.linearRampToValueAtTime(0, t0 + at + len);
          o.connect(g); g.connect(c.destination); o.start(t0 + at); o.stop(t0 + at + len + 0.05);
        });
      } catch {}
    };
    tone(); ringT = setInterval(tone, kind === "ring" ? 2200 : 3000);
  }

  // ---- the call panel: opens from the phone button in the top bar (next to the personalities)
  const IC = {
    phone: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>',
    hang: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 0 1-.56.9 11.5 11.5 0 0 0-2.66 1.85 1 1 0 0 1-1.4 0L.29 13.08a1 1 0 0 1 0-1.41C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67a1 1 0 0 1 0 1.41l-2.48 2.48a1 1 0 0 1-1.4 0 11.3 11.3 0 0 0-2.67-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9z"/></svg>',
    chat: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    mic: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    micOff: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l18 18M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.1 3.8M5 11a7 7 0 0 0 10.7 6M12 18v3"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    eye: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    screen: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4M9 10l3-3 3 3M12 7v6"/></svg>',
    addp: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>',
  };
  let popOpen = false, autoOpened = false, cview = "friends", hideT = null;
  let autoHide = localStorage.getItem("zoro_call_autohide") !== "0";   // close the panel by itself when you move away
  const unread = {};            // friend key -> messages that came while their chat was closed
  const hueOf = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const initials = (n) => String(n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const avatarOf = (name, key, cls = "", dot = "") =>
    `<span class="cp-av ${cls}" style="--h:${hueOf(key || name)}">${esc(initials(name))}${dot ? `<i class="cp-dot ${dot}"></i>` : ""}</span>`;

  const callWrap = document.createElement("div");
  callWrap.className = "call-wrap";
  callWrap.innerHTML = `<button type="button" class="call-top" id="callTop" title="Zoro calls" aria-label="Zoro calls" aria-haspopup="dialog">${IC.phone}<span class="ct-time"></span><i class="ct-st"></i></button>`;
  document.querySelector(".persona-switch").after(callWrap);
  const callTop = callWrap.querySelector("#callTop");
  const callPop = document.createElement("div");
  callPop.className = "call-pop"; callPop.id = "callPop"; callPop.hidden = true; callPop.setAttribute("role", "dialog"); callPop.setAttribute("aria-label", "Zoro calls");
  document.body.appendChild(callPop);

  function placePop() {
    const r = callTop.getBoundingClientRect();
    callPop.style.top = Math.round(r.bottom + 10) + "px";
    callPop.style.right = Math.max(10, Math.round(innerWidth - r.right - 8)) + "px";
  }
  function openPop(on, auto = false) {
    popOpen = on ?? !popOpen; autoOpened = popOpen && auto;
    if (popOpen) { placePop(); renderCalls(); }
    callPop.hidden = !popOpen; callTop.classList.toggle("open", popOpen);
    if (popOpen) armHide(6000); else clearTimeout(hideT);
  }
  // Auto-hide: shut the panel a moment after the pointer leaves it (or if it's never used),
  // but never while a call is ringing or something half-typed is in it.
  function armHide(ms) {
    clearTimeout(hideT);
    if (!autoHide || !popOpen) return;
    hideT = setTimeout(() => {
      if (!popOpen || (call && (call.state === "ringing" || call.state === "calling"))) return;
      const busy = [...callPop.querySelectorAll("input:not([type=checkbox])")].some((i) => i.value.trim() && i.id !== "cMyName");
      if (busy || callPop.matches(":hover") || callWrap.matches(":hover")) return armHide(ms);
      openPop(false);
    }, ms);
  }
  [callPop, callWrap].forEach((el) => {
    el.addEventListener("pointerenter", () => clearTimeout(hideT));
    el.addEventListener("pointerleave", () => armHide(1500));
  });
  callTop.addEventListener("click", () => openPop());
  addEventListener("resize", () => { if (popOpen) placePop(); });
  document.addEventListener("pointerdown", (e) => {
    if (popOpen && !callPop.contains(e.target) && !callWrap.contains(e.target) && !(call && call.state === "ringing")) openPop(false);
  });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && popOpen) openPop(false); });

  function paintTop() {
    const ring = !!call && (call.state === "ringing" || call.state === "calling"), live = !!call && !ring;
    callTop.classList.toggle("ringing", !!call && call.state === "ringing");
    callTop.classList.toggle("calling", !!call && call.state === "calling");
    callTop.classList.toggle("live", live);
    callTop.querySelector(".ct-time").textContent = live && call.started ? callDur(Math.round((Date.now() - call.started) / 1000)) : "";
    callTop.dataset.st = peerState;
    const n = FD().incoming.length + Object.values(unread).reduce((a, b) => a + b, 0);
    if (n && !call) callTop.dataset.badge = n > 9 ? "9+" : n; else delete callTop.dataset.badge;
  }
  function showCallBox() {   // the live call card sits at the top of the panel
    paintTop();
    if (!call) return;
    if (!popOpen) openPop(true, true);
    renderCalls();
  }
  function tickCall() {   // once a second: just the timer, don't rebuild the panel
    paintTop();
    const el = callPop.querySelector(".cp-live .cp-lstate");
    if (el && call?.state === "talking") el.textContent = liveState();
  }
  const liveState = () => {
    if (!call) return "";
    if (call.state !== "talking") return { ringing: call.stranger ? "Incoming call · not a friend" : call.withNames?.length ? `Group call with ${call.withNames.join(", ")}` : "Incoming Zoro call…", calling: "Calling…", connecting: "Connecting…" }[call.state];
    const n = call.members.size;
    return callDur(Math.round((Date.now() - call.started) / 1000)) + (n > 1 ? ` · ${n + 1} people` : "") + (call.muted ? " · muted" : "");
  };
  const roundBtn = (cb, icon, label, cls = "") => `<button class="cp-round ${cls}" data-cb="${cb}" title="${label}">${icon}<small>${label}</small></button>`;
  function liveCard() {
    if (!call) return "";
    const ring = call.state === "ringing" || call.state === "calling";
    const mem = [...call.members.values()];
    const group = mem.length > 1;
    const title = group ? "Group call" : call.name;
    let btns;
    if (call.state === "ringing") btns = roundBtn("decline", IC.hang, "Decline", "no") + roundBtn("answer", IC.phone, "Answer", "ok wiggle");
    else {
      btns = roundBtn("mute", call.muted ? IC.micOff : IC.mic, call.muted ? "Unmute" : "Mute", call.muted ? "on" : "");
      if (call.state === "talking") {
        if (canShare()) btns += roundBtn("share", IC.screen, call.screen ? "Stop share" : "Share", call.screen ? "on" : "");
        if (mem.length < MAX_OTHERS) btns += roundBtn("pick", IC.addp, "Add", call.picking ? "on" : "");
      }
      btns += roundBtn("hangup", IC.hang, "End", "no");
    }
    const people = group || call.state === "talking" ? `<div class="cp-people">${mem.map((m) => `<div class="cp-pm ${m.state}" title="${esc(m.name)}${m.state === "talking" ? "" : " · " + (m.state === "calling" ? "ringing…" : "connecting…")}">
        ${avatarOf(m.name, m.key, "sm")}<small>${esc(m.name.split(" ")[0])}</small>${call.viewing?.key === m.key ? `<i class="cp-pscreen" title="Sharing their screen">${IC.screen}</i>` : ""}</div>`).join("")}</div>` : "";
    let pick = "";
    if (call.picking && call.state === "talking") {
      const can = FD().friends.filter((f) => !call.members.has(f.key)).sort((a, b) => online.has(b.key) - online.has(a.key) || a.name.localeCompare(b.name));
      pick = `<div class="cp-pick"><div class="cp-sub">Add to this call</div>${can.length ? can.map((f) => `<div class="cp-row" data-cb="add" data-k="${esc(f.key)}" title="Add ${esc(f.name)}">${avatarOf(f.name, f.key, "sm", online.has(f.key) ? "on" : "")}
          <div class="cp-rt"><b>${esc(f.name)}</b><small>${online.has(f.key) ? "online" : "offline"}</small></div><span class="cp-pill ok">Add</span></div>`).join("") : `<div class="cp-empty">No other friends to add</div>`}</div>`;
    }
    const sharing = call.screen ? `<div class="cp-sharing"><i></i>You're sharing your screen${call.screen.stream.getAudioTracks().length ? " with sound" : ""}<button class="cp-pill" data-cb="share">Stop</button></div>` : "";
    const watching = call.viewing && viewer.classList.contains("mini") ? `<div class="cp-sharing view"><i></i>Watching a shared screen<button class="cp-pill" data-cb="view">Show</button></div>` : "";
    return `<div class="cp-live ${call.state} ${group ? "group" : ""}" style="--h:${hueOf(call.key)}">
      ${group ? "" : `<div class="cp-lav ${ring ? "pulse" : ""}">${avatarOf(call.name, call.key, "xl")}</div>`}
      <div class="cp-lname">${esc(title)}</div><div class="cp-lstate">${esc(liveState())}</div>
      ${group ? people : ""}${sharing}${watching}
      <div class="cp-lbtns">${btns}</div>${pick}</div>`;
  }
  callPop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-cb]"); if (!b) return;
    const cb = b.dataset.cb;
    if (cb === "share") { if (call?.screen) stopShare(); else startShare(); return; }
    if (cb === "pick") { if (call) { call.picking = !call.picking; renderCalls(); } return; }
    if (cb === "add") { addToCall(b.dataset.k); return; }
    if (cb === "view") { viewer.classList.remove("mini"); paintViewerSize(); renderCalls(); return; }
    ({ answer: answerCall, decline: declineCall, hangup: hangUp, mute: toggleCallMute })[cb]?.();
  });

  // ---- panel contents
  function paintPeer() { paintTop(); if (popOpen && !callPop.contains(document.activeElement)) renderCalls(); }
  function paintFriends() { paintPeer(); }
  function paintCallBadge() { paintTop(); }
  function renderCalls() {
    paintTop();
    if (!popOpen) return;
    const keep = {}, focus = document.activeElement?.id;   // re-rendering mustn't wipe what's being typed
    ["cKey", "cName", "cMyName", "cMsg"].forEach((id) => { const el = $("#" + id); if (el && el.value) keep[id] = el.value; });
    callPop.innerHTML = call && !chatWith ? liveCard() : liveCard() + callsBody();
    for (const [id, v] of Object.entries(keep)) { const el = $("#" + id); if (el) el.value = v; }
    if (focus && callPop.querySelector("#" + focus)) { const el = $("#" + focus); el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
    const log = $("#cLog"); if (log) log.scrollTop = log.scrollHeight;
  }
  function callsBody() {
    const F = FD();
    if (!F.key) return `<div class="cp-empty">Loading…</div>`;
    const st = { online: ["on", "Online"], connecting: ["wait", "Connecting…"], offline: ["off", "Offline · retrying"],
                 taken: ["wait", "Open in another window"], off: ["off", isActive ? "Starting…" : "Active in another tab"] }[peerState] || ["off", ""];
    const keyRow = `<div class="cp-keyrow"><div class="cp-rt"><small>Your call key</small><b class="mono">${esc(showKey ? F.key : F.key.slice(0, 3) + "••••-••••-" + F.key.slice(-4))}</b></div>
      <button class="cp-ib ghost" data-c="showkey" title="${showKey ? "Hide" : "Show"} key">${IC.eye}</button><button class="cp-ib ghost" data-c="copykey" title="Copy key">${IC.copy}</button></div>`;
    const subHead = (title) => `<div class="cp-head"><button class="cp-ib ghost" data-c="view" data-v="friends" title="Back">${IC.back}</button><div class="cp-ht"><b>${title}</b></div></div>`;

    if (chatWith && friendOf(chatWith)) {   // one chat
      const f = friendOf(chatWith), on = online.has(f.key), msgs = F.messages[chatWith] || [];
      let day = "";
      const rows = msgs.map((m) => {
        const d = m.at.slice(0, 10), sep = d !== day ? `<div class="cp-day">${esc(new Date(m.at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }))}</div>` : ""; day = d;
        return `${sep}<div class="bub ${m.from}"><span>${esc(m.text)}</span><small>${esc(m.at.slice(11, 16))}${m.from === "me" ? (m.delivered ? " ✓✓" : " ·") : ""}</small></div>`;
      }).join("");
      return `<div class="cp-head">
          <button class="cp-ib ghost" data-c="closechat" title="Back">${IC.back}</button>
          ${avatarOf(f.name, f.key, "sm", on ? "on" : "")}
          <div class="cp-ht"><b>${esc(f.name)}</b><small>${on ? "online" : "offline"}</small></div>
          <button class="cp-ib ghost hov" data-c="remove" data-k="${esc(f.key)}" title="Remove friend">${IC.trash}</button>
          <button class="cp-ib call" data-c="call" data-k="${esc(f.key)}" title="Call ${esc(f.name)}">${IC.phone}</button>
        </div>
        <div class="chatlog" id="cLog">${rows || `<div class="cp-empty">Say hi 👋</div>`}</div>
        <div class="cp-compose"><input id="cMsg" maxlength="2000" placeholder="Message" autocomplete="off"><button class="cp-send" data-c="send" title="Send">${IC.send}</button></div>`;
    }
    if (cview === "add") {
      let h = subHead("Add a friend") + `<div class="cp-body"><div class="cp-form">
          <input id="cKey" class="mono" maxlength="24" placeholder="Their key · ZR-XXXX-XXXX-XXXX" spellcheck="false" autocomplete="off">
          <input id="cName" maxlength="40" placeholder="Their name (optional)" autocomplete="off">
          <div class="cp-fb"><button class="cp-pill ok" data-c="add">Send request</button><button class="cp-pill" data-c="callkey">Call</button></div>
        </div>`;
      if (F.outgoing.length) h += `<div class="cp-sub">Waiting</div>` + F.outgoing.map((r) => `<div class="cp-row">${avatarOf(r.name || "?", r.key, "sm")}
          <div class="cp-rt"><b>${esc(r.name || r.key)}</b><small>${links.get(pidCache.get(r.key))?.ok ? "Delivered" : "Sends when they're online"}</small></div>
          <button class="cp-ib ghost hov" data-c="cancel" data-k="${esc(r.key)}" title="Cancel request">${IC.close}</button></div>`).join("");
      return h + `<div class="cp-foot">${keyRow}</div></div>`;
    }
    if (cview === "me") {
      return subHead("Settings") + `<div class="cp-body">
        ${keyRow}
        <div class="cp-row"><div class="cp-rt"><small>Your name</small><input id="cMyName" class="cp-bare" maxlength="40" placeholder="As friends see it" value="${esc(F.name_set ? F.name : "")}"></div>
          <button class="cp-pill" data-c="setname">Save</button></div>
        <label class="cp-row toggle"><div class="cp-rt"><b>Calls from non-friends</b><small>${F.allow_unknown ? "Anyone with your key" : "Friends only"}</small></div>
          <input type="checkbox" id="cAllow" class="cp-sw" ${F.allow_unknown ? "checked" : ""}></label>
        <label class="cp-row toggle"><div class="cp-rt"><b>Auto-hide this panel</b><small>Closes when you move away</small></div>
          <input type="checkbox" id="cAutoHide" class="cp-sw" ${autoHide ? "checked" : ""}></label>
        <div class="cp-row"><div class="cp-rt"><b>New key</b><small>Only if your key leaked</small></div><button class="cp-pill" data-c="newkey">Reset</button></div>
      </div>`;
    }
    const recent = cview === "recent";
    let h = `<div class="cp-head">
        <div class="cp-ht"><b>Calls</b><small><i class="cp-dot ${st[0]}"></i>${esc(st[1])}</small></div>
        <button class="cp-ib ghost" data-c="view" data-v="add" title="Add a friend">${IC.plus}</button>
        <button class="cp-ib ghost" data-c="view" data-v="me" title="Settings">${IC.gear}</button>
      </div>
      <div class="cp-seg"><button data-c="view" data-v="friends" aria-selected="${!recent}">Friends</button><button data-c="view" data-v="recent" aria-selected="${recent}">Recent</button></div>
      <div class="cp-body">`;
    if (recent) {
      const calls = (F.calls || []).slice(-15).reverse();
      h += calls.length ? calls.map((c) => `<div class="cp-row"${friendOf(c.key) ? ` data-c="call" data-k="${esc(c.key)}" title="Call back"` : ""}>${avatarOf(c.name || "?", c.key, "sm")}
          <div class="cp-rt"><b class="${c.missed ? "bad" : ""}">${esc(c.name || c.key)}</b><small>${c.dir === "in" ? "↙" : "↗"} ${c.missed ? "Missed" : c.secs ? callDur(c.secs) : c.declined || c.dir === "in" ? "Declined" : "No answer"} · ${esc(when(c.at))}</small></div></div>`).join("")
        : `<div class="cp-empty">No calls yet</div>`;
      return h + `</div>`;
    }
    h += F.incoming.map((r) => `<div class="cp-row req">${avatarOf(r.name, r.key, "sm")}
        <div class="cp-rt"><b>${esc(r.name)}</b><small>Friend request</small></div>
        <button class="cp-ib ghost" data-c="decline" data-k="${esc(r.key)}" title="Decline">${IC.close}</button><button class="cp-pill ok" data-c="accept" data-k="${esc(r.key)}">Accept</button></div>`).join("");
    const fr = F.friends.slice().sort((a, b) => (online.has(b.key) - online.has(a.key)) || a.name.localeCompare(b.name));
    h += fr.map((f) => {
      const on = online.has(f.key), last = (F.messages[f.key] || []).slice(-1)[0], u = unread[f.key] || 0;
      return `<div class="cp-row" data-c="chat" data-k="${esc(f.key)}" title="Chat with ${esc(f.name)}">${avatarOf(f.name, f.key, "sm", on ? "on" : "")}
        <div class="cp-rt"><b>${esc(f.name)}</b><small class="${u ? "new" : ""}">${last ? esc((last.from === "me" ? "You: " : "") + last.text.slice(0, 40)) : on ? "online" : "offline"}</small></div>
        ${u ? `<span class="cp-unread">${u}</span>` : ""}
        <button class="cp-ib call" data-c="call" data-k="${esc(f.key)}" title="Call ${esc(f.name)}">${IC.phone}</button></div>`;
    }).join("");
    if (!fr.length && !F.incoming.length) h += `<div class="cp-empty">No friends yet<br><button class="cp-pill ok" data-c="view" data-v="add">Add a friend</button></div>`;
    return h + `</div>`;
  }
  async function callsClick(t) {
    const c = t.dataset.c, k = t.dataset.k, F = FD();
    const val = (id) => ($("#" + id)?.value || "").trim();
    if (c === "closepop") openPop(false);
    else if (c === "view") { cview = t.dataset.v; renderCalls(); setTimeout(() => (cview === "add" ? $("#cKey") : null)?.focus(), 0); }
    else if (c === "showkey") { showKey = !showKey; renderCalls(); }
    else if (c === "copykey") { await navigator.clipboard.writeText(F.key).then(() => toast("Your Zoro call key is copied"), () => toast(F.key, 8000)); }
    else if (c === "setname") { await fapi({ action: "set_name", name: val("cMyName") }); toast("Saved"); }
    else if (c === "add") {
      const key = normKey(val("cKey")); if (!key) { toast("Paste their key: it looks like ZR-XXXX-XXXX-XXXX"); return; }
      const name = val("cName");
      await fapi({ action: "request_out", key, name }); $("#cKey") && ($("#cKey").value = ""); $("#cName") && ($("#cName").value = "");
      toast(peerState === "online" ? "Friend request sent" : "Request saved: it goes out when you're online");
      const l = await linkTo(key); if (l && l.ok) l.conn.send({ t: "req", name: FD().name });
    }
    else if (c === "callkey") { const key = normKey(val("cKey")); if (!key) { toast("Paste their key first"); return; } startCall(key, val("cName") || key); }
    else if (c === "accept") {
      const r = F.incoming.find((x) => x.key === k);
      await fapi({ action: "accept", key: k, name: r?.name }); toast(`${r?.name || "They"} is now your Zoro friend`);
      sendTo(k, { t: "accept", name: FD().name });
      if ([...links.values()].some((x) => x.key === k && x.ok)) { online.add(k); paintFriends(); } else linkTo(k);
    }
    else if (c === "decline") await fapi({ action: "decline", key: k });
    else if (c === "cancel") await fapi({ action: "cancel", key: k });
    else if (c === "remove") { const f = friendOf(k); if (confirm(`Remove ${f?.name || "this friend"}? Your chat with them is deleted too.`)) { await fapi({ action: "remove", key: k }); online.delete(k); if (chatWith === k) chatWith = null; renderCalls(); } }
    else if (c === "call") startCall(k);
    else if (c === "chat") { chatWith = k; delete unread[k]; renderCalls(); setTimeout(() => $("#cMsg")?.focus(), 0); }
    else if (c === "closechat") { chatWith = null; renderCalls(); }
    else if (c === "send") { const m = val("cMsg"); if (!m) return; $("#cMsg").value = ""; await sendMessage(chatWith, m); $("#cMsg")?.focus(); }
    else if (c === "newkey") { if (confirm("Get a new Zoro call key? The old key stops working right away.")) { await fapi({ action: "new_key" }); showKey = true; startPeer(); toast("New key ready: share it with your friends"); } }
  }
  callPop.addEventListener("click", (e) => {
    const t = e.target.closest("[data-c]"); if (!t || !callPop.contains(t)) return;
    if (t.classList.contains("cp-row") && e.target.closest("button")) return;   // a button inside the row handles it
    callsClick(t).catch((err) => toast(err.message));
  });
  callPop.addEventListener("change", (e) => {
    if (e.target.id === "cAutoHide") { autoHide = e.target.checked; localStorage.setItem("zoro_call_autohide", autoHide ? "1" : "0"); toast(autoHide ? "The panel hides by itself" : "The panel stays open until you close it"); return; }
    if (e.target.id === "cAllow") fapi({ action: "allow_unknown", on: e.target.checked }).catch((err) => toast(err.message)); });
  callPop.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (e.target.id === "cMsg") callsClick({ dataset: { c: "send" } }).catch((err) => toast(err.message));
    else if (e.target.id === "cKey" || e.target.id === "cName") callsClick({ dataset: { c: "add" } }).catch((err) => toast(err.message));
    else if (e.target.id === "cMyName") callsClick({ dataset: { c: "setname" } }).catch((err) => toast(err.message));
  });

  // ---------------------------------------------------------------- face mode
  function toggleFace(on) {
    on = on ?? !document.body.classList.contains("face");
    document.body.classList.toggle("face", on);
    placeOrb();
    if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $("#faceBtn").addEventListener("click", () => toggleFace());
  window.addEventListener("keydown", (e) => {
    if ((e.key === "f" || e.key === "F") && !typing() && !e.metaKey && !e.ctrlKey) toggleFace();
    if (e.key === "Escape" && document.body.classList.contains("face")) toggleFace(false);
  });

  // ---------------------------------------------------------------- greeting (Zoro speaks first)
  function greetingText() {
    const h = new Date().getHours(), name = S?.settings.user_name || "";
    const hi = S?.settings.language === "hi";
    const part = hi ? (h < 12 ? "सुप्रभात" : h < 17 ? "नमस्ते" : "शुभ संध्या") : (h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening");
    const next = (S?.reminders || []).find((r) => new Date(r.due) - new Date() < 12 * 3600e3);
    let t = hi ? `${part}${name ? " " + name : ""}! आज क्या करना है?` : `${part}${name ? ", " + name : ""}. What are we working on today?`;
    if (next) t += hi ? ` वैसे, ${when(next.due)} के लिए “${next.text}” सेट है।` : ` By the way, “${next.text}” is set for ${when(next.due)}.`;
    return t;
  }
  let greeted = false;
  function greet() {
    if (greeted || !S) return;
    greeted = true;
    const t = greetingText();
    caption(t);
    // Browsers only allow speech after a click or key press.
    const go = () => { window.removeEventListener("pointerdown", go); window.removeEventListener("keydown", go); speak(t); };
    if (navigator.userActivation?.hasBeenActive) speak(t);
    else { window.addEventListener("pointerdown", go, { once: true }); window.addEventListener("keydown", go, { once: true }); }
  }
  async function firstRun() {
    await refresh();
    if (!S) return setTimeout(firstRun, 1000);
    if (S.settings.user_name || localStorage.getItem("altron_hello_skipped")) { greet(); return; }
    $("#hello").hidden = false; $("#helloName").focus();
  }
  $("#helloForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#helloName").value.trim();
    if (!name) return;
    S = await api("/api/settings", { body: { user_name: name } });
    $("#hello").hidden = true; greet();
  });
  $("#helloSkip").addEventListener("click", () => { localStorage.setItem("altron_hello_skipped", "1"); $("#hello").hidden = true; greet(); });

  // ---------------------------------------------------------------- boot
  emptyFeed();
  setState(wakeOn ? "sleeping" : "idle");
  firstRun();
  connect();
  paintMicOff();
  if (wakeOn && !micMuted) {
    // Browsers need a click before the mic/audio can start.
    const kick = async () => { if (await startMic()) ctx.resume(); window.removeEventListener("pointerdown", kick); };
    window.addEventListener("pointerdown", kick);
    status("Click anywhere to start listening");
  }
})();
