"""Roman Hinglish -> Devanagari, only for speaking (the screen keeps the Roman text).

Kokoro's Hindi voices read Devanagari like a native speaker but read Roman Hinglish with English rules
("kar diya" comes out garbled). So before a Hindi voice speaks, Hindi words are converted to Devanagari
and English words (alarm, set, YouTube) are left as they are; espeak switches to English for those.

Words are decided in this order: the word list below, then English (a list of common English words),
then a rule-based converter if the word looks Hindi, otherwise it stays as English.
"""
import re

# Common Hinglish words, written the way people type them -> Devanagari.
LEX = {
    "haan": "हाँ", "han": "हाँ", "ha": "हाँ", "haa": "हाँ", "nahi": "नहीं", "nahin": "नहीं", "nai": "नहीं", "na": "ना",
    "main": "मैं", "mai": "मैं", "mein": "में", "me": "में", "hum": "हम", "tum": "तुम", "aap": "आप", "tu": "तू",
    "mera": "मेरा", "meri": "मेरी", "mere": "मेरे", "tera": "तेरा", "teri": "तेरी", "tere": "तेरे", "tumhara": "तुम्हारा",
    "tumhari": "तुम्हारी", "tumhare": "तुम्हारे", "aapka": "आपका", "aapki": "आपकी", "aapke": "आपके", "hamara": "हमारा",
    "uska": "उसका", "uski": "उसकी", "uske": "उसके", "woh": "वो", "wo": "वो", "yeh": "ये", "ye": "ये", "voh": "वो",
    "hai": "है", "hain": "हैं", "ho": "हो", "hoon": "हूँ", "hun": "हूँ", "hu": "हूँ", "tha": "था", "thi": "थी",
    "thhe": "थे", "hoga": "होगा", "hogi": "होगी", "honge": "होंगे", "hua": "हुआ", "hui": "हुई", "hue": "हुए",
    "ka": "का", "ki": "की", "ke": "के", "ko": "को", "se": "से", "par": "पर", "pe": "पे", "tak": "तक", "liye": "लिए",
    "lie": "लिए", "aur": "और", "ya": "या", "bhi": "भी", "hi": "ही", "toh": "तो", "to": "तो", "lekin": "लेकिन",
    "magar": "मगर", "par.": "पर", "kyunki": "क्योंकि", "agar": "अगर", "jab": "जब", "tab": "तब", "phir": "फिर",
    "fir": "फिर", "ab": "अब", "abhi": "अभी", "kabhi": "कभी", "sab": "सब", "sabhi": "सभी", "kuch": "कुछ",
    "kuchh": "कुछ", "bahut": "बहुत", "bohot": "बहुत", "bahot": "बहुत", "thoda": "थोड़ा", "thodi": "थोड़ी",
    "thode": "थोड़े", "zyada": "ज़्यादा", "jyada": "ज़्यादा", "kam": "कम", "bas": "बस", "sirf": "सिर्फ़",
    "kya": "क्या", "kyu": "क्यों", "kyun": "क्यों", "kyon": "क्यों", "kaise": "कैसे", "kaisa": "कैसा", "kaisi": "कैसी",
    "kaun": "कौन", "kahan": "कहाँ", "kaha": "कहा", "kidhar": "किधर", "idhar": "इधर", "udhar": "उधर",
    "kitna": "कितना", "kitni": "कितनी", "kitne": "कितने", "kab": "कब", "jo": "जो", "jaise": "जैसे",
    "yaar": "यार", "yar": "यार", "bhai": "भाई", "dost": "दोस्त", "ji": "जी", "achha": "अच्छा", "acha": "अच्छा",
    "accha": "अच्छा", "achhi": "अच्छी", "achhe": "अच्छे", "theek": "ठीक", "thik": "ठीक", "sahi": "सही",
    "galat": "ग़लत", "bilkul": "बिल्कुल", "shayad": "शायद", "zaroor": "ज़रूर", "jaroor": "ज़रूर", "pakka": "पक्का",
    "chalo": "चलो", "chal": "चल", "chalao": "चलाओ", "chala": "चला", "chalu": "चालू", "karo": "करो", "kar": "कर",
    "karna": "करना", "karta": "करता", "karti": "करती", "karte": "करते", "karunga": "करूँगा", "karungi": "करूँगी",
    "kiya": "किया", "kiye": "किए", "kardo": "कर दो", "diya": "दिया", "di": "दी", "diye": "दिए", "de": "दे",
    "do": "दो", "dena": "देना", "dekho": "देखो", "dekh": "देख", "dekha": "देखा", "dikhao": "दिखाओ", "suno": "सुनो",
    "sun": "सुन", "suna": "सुना", "bolo": "बोलो", "bol": "बोल", "bola": "बोला", "batao": "बताओ", "bata": "बता",
    "bataya": "बताया", "samjha": "समझा", "samjho": "समझो", "samajh": "समझ", "socho": "सोचो", "socha": "सोचा",
    "jao": "जाओ", "ja": "जा", "jana": "जाना", "gaya": "गया", "gayi": "गई", "gaye": "गए", "aao": "आओ", "aaya": "आया",
    "aayi": "आई", "aaye": "आए", "aa": "आ", "raha": "रहा", "rahi": "रही", "rahe": "रहे", "rakho": "रखो",
    "lo": "लो", "le": "ले", "liya": "लिया", "lena": "लेना", "mil": "मिल", "mila": "मिला", "mili": "मिली",
    "milega": "मिलेगा", "sakta": "सकता", "sakti": "सकती", "sakte": "सकते", "chahiye": "चाहिए", "chahta": "चाहता",
    "lagta": "लगता", "lagti": "लगती", "laga": "लगा", "wala": "वाला", "wali": "वाली", "wale": "वाले",
    "mat": "मत", "matlab": "मतलब", "baat": "बात", "kaam": "काम", "time": "टाइम", "din": "दिन", "raat": "रात",
    "subah": "सुबह", "shaam": "शाम", "dopahar": "दोपहर", "aaj": "आज", "kal": "कल", "parso": "परसों",
    "baje": "बजे", "ghanta": "घंटा", "ghante": "घंटे", "minute": "मिनट", "mausam": "मौसम", "garmi": "गर्मी",
    "sardi": "सर्दी", "thand": "ठंड", "baarish": "बारिश", "bahar": "बाहर", "andar": "अंदर", "ghar": "घर",
    "gaana": "गाना", "gana": "गाना", "gaane": "गाने", "awaaz": "आवाज़", "awaz": "आवाज़", "khana": "खाना",
    "paani": "पानी", "pani": "पानी", "chai": "चाय", "neend": "नींद", "raasta": "रास्ता", "rasta": "रास्ता",
    "duniya": "दुनिया", "zindagi": "ज़िंदगी", "dil": "दिल", "dimaag": "दिमाग़", "talwar": "तलवार", "ladai": "लड़ाई",
    "ek": "एक", "teen": "तीन", "chaar": "चार", "char": "चार", "paanch": "पाँच", "panch": "पाँच", "chhe": "छह",
    "saat": "सात", "aath": "आठ", "nau": "नौ", "das": "दस", "sau": "सौ", "hazaar": "हज़ार", "hazar": "हज़ार",
    "pehle": "पहले", "pahle": "पहले", "baad": "बाद", "saath": "साथ", "sath": "साथ", "upar": "ऊपर", "neeche": "नीचे",
    "chinta": "चिंता", "fikar": "फ़िक्र", "fikr": "फ़िक्र", "khud": "ख़ुद", "apna": "अपना", "apni": "अपनी",
    "apne": "अपने", "sach": "सच", "jhooth": "झूठ", "mazaa": "मज़ा", "maza": "मज़ा", "shukriya": "शुक्रिया",
    "dhanyavaad": "धन्यवाद", "maaf": "माफ़", "sorry.": "सॉरी", "namaste": "नमस्ते", "alvida": "अलविदा",
    "bhoolna": "भूलना", "bhool": "भूल", "yaad": "याद", "pyaar": "प्यार", "khush": "ख़ुश", "dukh": "दुख",
}

# Common English words that also look like Hindi spellings: keep them English.
ENGLISH = set("""a an the i you he she it we they me my your his her its our their is am are was were be been being
have has had do does did done will would shall should can could may might must not no yes ok okay so if or and but
at in on of for with from by up down out over under into about as than then there here this that these those what
when where who why how which all any some one two three four five six seven eight nine ten hundred thousand first
last next new old good bad great nice cool fine sure please thanks thank sorry hello hi hey bye welcome right left
time day today tomorrow yesterday morning evening night week month year minute minutes hour hours second seconds
alarm timer reminder set open close play pause stop start music song songs video videos youtube spotify whatsapp
instagram google chrome brave app apps phone call message messages email mail chat file files folder document
documents photo photos camera screen battery volume brightness wifi bluetooth internet online offline website
web page link search news weather settings setting mode dark light done ready working error problem update
system laptop computer mac pc windows code project task job note notes list memory voice name mobile number
""".split())

HINDI_HINT = re.compile(r"aa|ee|oo|kh|gh|ch|jh|th|dh|bh|ph|sh|iy|ey|ai[nh]?$|(?:na|ne|ni|ta|te|ti|ga|ge|gi|ya|ye|yi|o)$")

CONS = [("chh", "छ"), ("ksh", "क्ष"), ("kh", "ख"), ("gh", "घ"), ("ch", "च"), ("jh", "झ"), ("th", "थ"), ("dh", "ध"),
        ("ph", "फ"), ("bh", "भ"), ("sh", "श"), ("ng", "ंग"), ("k", "क"), ("g", "ग"), ("j", "ज"), ("t", "त"),
        ("d", "द"), ("n", "न"), ("p", "प"), ("b", "ब"), ("m", "म"), ("y", "य"), ("r", "र"), ("l", "ल"), ("v", "व"),
        ("w", "व"), ("s", "स"), ("h", "ह"), ("z", "ज़"), ("f", "फ़"), ("q", "क"), ("x", "क्स"), ("c", "क")]
VOW = [("aa", "आ", "ा"), ("ai", "ऐ", "ै"), ("au", "औ", "ौ"), ("ee", "ई", "ी"), ("ii", "ई", "ी"), ("oo", "ऊ", "ू"),
       ("uu", "ऊ", "ू"), ("a", "अ", ""), ("i", "इ", "ि"), ("u", "उ", "ु"), ("e", "ए", "े"), ("o", "ओ", "ो")]


def translit(word):
    """Rule-based Roman -> Devanagari for one lowercase word."""
    out, i, n, after_cons = "", 0, len(word), False
    while i < n:
        for rom, full, sign in VOW:
            if word.startswith(rom, i):
                end = i + len(rom) == n
                if after_cons:
                    if rom == "a" and end:
                        out += "ा"                 # gaya, diya: a final 'a' is long
                    elif rom == "i" and end:
                        out += "ी"                 # ki, thi
                    else:
                        out += sign
                else:
                    out += full
                i += len(rom)
                after_cons = False
                break
        else:
            for rom, dev in CONS:
                if word.startswith(rom, i):
                    nxt = word[i + len(rom):i + len(rom) + 1]
                    if rom == "n" and after_cons is False and out and nxt and nxt not in "aeiouy":
                        out += "ं"                 # thand -> ठंड style nasal before a consonant
                    else:
                        if after_cons:
                            out += "्"             # consonant cluster
                        out += dev
                    i += len(rom)
                    after_cons = not (rom == "n" and out.endswith("ं")) and dev[-1] not in "ं"
                    break
            else:
                out += word[i]
                i += 1
                after_cons = False
    return out


def _word(w):
    low = w.lower()
    if low in LEX:
        return LEX[low]
    if low in ENGLISH or not low.isalpha() or not low.isascii():
        return w
    if re.search(r"(ing|tion|sion|ment|ness|ly|ful|less|ed|er|ers|es)$", low) and low not in LEX and len(low) > 4:
        return w                                    # charging, settings, opened, player: English
    if w[:1].isupper() and w[1:].islower() and len(w) > 3:
        return w                                    # names and brands: Riya, YouTube, Pune
    if HINDI_HINT.search(low):
        return translit(low)
    return w


def to_speech(text):
    """'Haan yaar, alarm set kar diya' -> 'हाँ यार, alarm set कर दिया'. Devanagari text is left alone."""
    if re.search(r"[ऀ-ॿ]", text) and not re.search(r"[A-Za-z]{3,}", text):
        return text
    return re.sub(r"[A-Za-z]+(?:'[a-z]+)?", lambda m: _word(m.group(0)), text)


def looks_hinglish(text):
    words = re.findall(r"[A-Za-z]+", text.lower())
    if not words:
        return False
    hits = sum(1 for w in words if w in LEX and w not in ENGLISH)
    return hits >= max(1, len(words) // 6)
