"""Plain-language explanation. The LLM (optional) may only restate computed numbers."""
import logging
import re

import requests

from . import config

log = logging.getLogger("explain")


def rupees(usd):
    n = int(round(abs(usd) * config.INR_PER_USD))
    s = str(n)
    if len(s) > 3:  # Indian digit grouping: 1,23,456
        head, tail = s[:-3], s[-3:]
        head = re.sub(r"(\d)(?=(\d\d)+$)", r"\1,", head)
        s = f"{head},{tail}"
    return ("-" if usd < 0 and n else "") + "₹" + s


def signed(usd):
    return ("+" if usd >= 0 else "") + rupees(usd)


def facts(result, budget_usd):
    lines = [f"Overnight loss budget: {rupees(budget_usd)}."]
    for u in result:
        p, a = u["prediction"], u["assessment"]
        lines.append(f"{u['underlying']}: model's plausible move until wake-up is +{p['up']*100:.1f}% "
                     f"to -{p['down']*100:.1f}% (95% level).")
        if p["events"] or p["forced_events"]:
            names = ", ".join(sorted({e["name"] for e in p["events"]} | set(p["forced_events"])))
            lines.append(f"{names} falls in the window, so the range is widened {p['event_multiplier']:.2f}x.")
        lines.append(f"Worst plausible loss on {u['underlying']} positions: {rupees(a['worst_usd'])}. "
                     f"If the move were twice that big: {rupees(a['stress_usd'])}.")
        if p["unsure"]:
            lines.append("The model is unsure (" + "; ".join(p["unsure"]) + "), so it only pauses new entries.")
        elif a["action"] == "NO_ACTION":
            lines.append("That is inside the budget, so no hedge is needed tonight.")
        elif a["action"] == "HEDGE":
            h, n = a["hedge"], a.get("night_plan")
            if h and h["meets_budget"]:
                legs = " and ".join(f"buy {l['lots']} x {l['symbol']}" for l in h["legs"])
                lines.append(f"Option hedge: {legs}. Costs {rupees(h['upfront_usd'])} up front, about "
                             f"{rupees(h['quiet_cost_usd'])} if the night is quiet, and lowers the worst case "
                             f"to {rupees(h['worst_usd'])}. On a quiet night the whole position ends about "
                             f"{signed(a['quiet_usd'])} without the hedge and {signed(h['quiet_book_usd'])} with it.")
            if n and n["meets_budget"]:
                stops = " and ".join(f"{l['side']} {l['lots']} {l['symbol']} if the price crosses {l['stop_price']:,.1f}"
                                     for l in n["legs"])
                lines.append(f"Night Plan: stop orders on Delta ({stops}) cost nothing unless the price crosses them. "
                             f"Worst case {rupees(n['worst_usd'])} on a steady move, {rupees(n['whipsaw_usd'])} if the "
                             f"price triggers a stop and turns back.")
            if a.get("recommend"):
                lines.append(f"Recommended: {'the Night Plan' if a['recommend'] == 'NIGHT_PLAN' else 'the option hedge'}. "
                             f"{a['recommend_reason']}")
        elif a["action"] == "RESIZE":
            r = a["resize"]
            lines.append(f"No hedge with a liquid order book fits the budget, so close {r['close_pct']}% of the "
                         f"position (reduce-only). Worst case becomes {rupees(r['worst_usd'])}.")
        else:
            lines.append("No safe hedge or size cut fits the budget: new entries are paused.")
    return " ".join(lines)


def _numbers(text):
    return {n.replace(",", "").rstrip(".") for n in re.findall(r"\d[\d,]*\.?\d*", text)}


def explain(result, budget_usd):
    """Returns (text, source). Falls back to the template if the LLM adds any new number."""
    template = facts(result, budget_usd)
    if not config.LLM_API_KEY:
        return template, "template"
    prompt = ("Rewrite these facts for a retail options trader about to go to sleep. Under 90 words, "
              "plain English, no advice beyond the facts, keep every number and symbol exactly as "
              "written and add no new numbers.\n\nFACTS: " + template)
    try:
        if "anthropic" in config.LLM_BASE_URL:
            r = requests.post(config.LLM_BASE_URL + "/messages", timeout=20, headers={
                "x-api-key": config.LLM_API_KEY, "anthropic-version": "2023-06-01"},
                json={"model": config.LLM_MODEL, "max_tokens": 1000,
                      "messages": [{"role": "user", "content": prompt}]})
            r.raise_for_status()
            text = "".join(b.get("text", "") for b in r.json()["content"])
        else:  # any OpenAI-compatible endpoint (Groq, Gemini, OpenRouter, ...)
            r = requests.post(config.LLM_BASE_URL + "/chat/completions", timeout=20,
                              headers={"Authorization": f"Bearer {config.LLM_API_KEY}"},
                              json={"model": config.LLM_MODEL,
                                    "messages": [{"role": "user", "content": prompt}]})
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"]
        if text.strip() and _numbers(text) <= _numbers(template):
            return text.strip(), "llm (numbers verified)"
        log.warning("LLM output rejected: introduced new numbers")
    except (requests.RequestException, KeyError, ValueError, IndexError) as e:
        log.warning("LLM unavailable: %s", e)
    return template, "template"
