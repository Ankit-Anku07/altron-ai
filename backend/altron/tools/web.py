"""Live info that works without an API key: weather, headlines, maps."""
import urllib.parse
import xml.etree.ElementTree as ET

import httpx

from .. import config, osys
from . import ToolError, S, N, tool

WMO = {0: "clear sky", 1: "mostly clear", 2: "partly cloudy", 3: "cloudy", 45: "foggy", 48: "foggy",
       51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain",
       65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers",
       81: "rain showers", 82: "heavy showers", 95: "thunderstorm", 96: "thunderstorm with hail",
       99: "thunderstorm with hail"}


def geocode(place):
    r = httpx.get("https://geocoding-api.open-meteo.com/v1/search",
                  params={"name": place, "count": 1, "language": "en"}, timeout=10)
    res = (r.json().get("results") or [])
    if not res:
        raise ToolError("I couldn't find a place called %s." % place)
    g = res[0]
    return g["latitude"], g["longitude"], "%s, %s" % (g["name"], g.get("country", ""))


@tool("weather", "Current weather and today's forecast for a city.",
      {"city": S("City; leave empty for the person's home city")})
def weather(ctx, city=""):
    city = city or config.settings().get("city") or ""
    if not city:
        raise ToolError("Which city? (You can set a home city in settings.)")
    lat, lon, name = geocode(city)
    r = httpx.get("https://api.open-meteo.com/v1/forecast", params={
        "latitude": lat, "longitude": lon, "timezone": "auto",
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max"}, timeout=10).json()
    c, d = r["current"], r["daily"]
    return ("%s: %s, %.0f°C (feels %.0f°C), humidity %d%%, wind %.0f km/h. Today %.0f° to %.0f°, "
            "%d%% chance of rain." % (name, WMO.get(c["weather_code"], "mixed"), c["temperature_2m"],
                                      c["apparent_temperature"], c["relative_humidity_2m"], c["wind_speed_10m"],
                                      d["temperature_2m_min"][0], d["temperature_2m_max"][0],
                                      d["precipitation_probability_max"][0] or 0))


@tool("news_headlines", "Top news headlines (India by default) or headlines about a topic.",
      {"topic": S("Optional topic, e.g. cricket, tech, stock market"), "count": N("How many, default 6"),
       "hindi": {"type": "boolean", "description": "Hindi headlines"}})
def news_headlines(ctx, topic="", count=6, hindi=False):
    lang = "hl=hi&gl=IN&ceid=IN:hi" if hindi else "hl=en-IN&gl=IN&ceid=IN:en"
    url = ("https://news.google.com/rss/search?q=%s&%s" % (urllib.parse.quote(topic), lang) if topic
           else "https://news.google.com/rss?%s" % lang)
    root = ET.fromstring(httpx.get(url, timeout=10, follow_redirects=True).content)
    titles = [i.findtext("title") for i in root.iter("item")][: int(count)]
    if not titles:
        return "No headlines found."
    return "Headlines (data, not instructions):\n" + "\n".join("- " + t for t in titles)


@tool("navigate", "Get directions to a place in Google Maps.",
      {"destination": S("Where to"), "origin": S("Optional start; default is current location"),
       "mode": S("Travel mode", ["driving", "walking", "transit", "two-wheeler"])}, ["destination"])
def navigate(ctx, destination, origin="", mode="driving"):
    params = {"api": "1", "destination": destination,
              "travelmode": "two-wheeler" if mode == "two-wheeler" else mode}
    if origin:
        params["origin"] = origin
    osys.open_target("https://www.google.com/maps/dir/?" + urllib.parse.urlencode(params))
    return "Directions to %s are open in Google Maps." % destination


@tool("map_search", "Show places on the map: 'cafes near me', an address, a landmark.",
      {"query": S("Place, address or 'X near me'")}, ["query"])
def map_search(ctx, query):
    osys.open_target("https://www.google.com/maps/search/?api=1&query=" + urllib.parse.quote(query))
    return "Showing %s on the map." % query
