"""All settings come from environment variables (or a local .env file)."""
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

MARKET_URL = os.getenv("DELTA_MARKET_URL", "https://api.india.delta.exchange").rstrip("/")
TRADE_URL = os.getenv("DELTA_TRADE_URL", "https://cdn-ind.testnet.deltaex.org").rstrip("/")
API_KEY = os.getenv("DELTA_API_KEY", "")
API_SECRET = os.getenv("DELTA_API_SECRET", "")

IS_TESTNET = "testnet" in TRADE_URL
# Real order sending needs DRY_RUN=false AND a testnet URL. Production is never sent to.
DRY_RUN = os.getenv("DRY_RUN", "true").lower() != "false"
CAN_SEND = bool(API_KEY and API_SECRET) and IS_TESTNET and not DRY_RUN
# Balances are shown only for testnet accounts unless explicitly allowed (the site is public).
SHOW_ACCOUNT = IS_TESTNET or os.getenv("SHOW_ACCOUNT", "false").lower() == "true"

MAX_ORDER_LOTS = int(os.getenv("MAX_ORDER_LOTS", "1000"))
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "change-me")
INR_PER_USD = float(os.getenv("INR_PER_USD", "85"))

LLM_API_KEY = os.getenv("LLM_API_KEY", "")
LLM_BASE_URL = os.getenv("LLM_BASE_URL", "https://api.anthropic.com/v1").rstrip("/")
LLM_MODEL = os.getenv("LLM_MODEL", "claude-haiku-5-5")

DATA_DIR = ROOT / "data"
UNDERLYINGS = ("BTC", "ETH")
