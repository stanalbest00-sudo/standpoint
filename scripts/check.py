#!/usr/bin/env python3
"""Site checks. Run before every deploy (the GitHub workflow does this).

  python3 scripts/check.py

Fails (exit 1) if content data is invalid, if re-running an import would change
or overwrite anything, or if the built pages contain a broken link, a replay
button pointing at the wrong video, an unpublished episode, or an unverified
social link.
"""
import copy
import datetime as dt
import html.parser
import importlib.util
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from urllib.parse import urlparse

ROOT = pathlib.Path(__file__).resolve().parent.parent
errors = []


def fail(msg):
    errors.append(msg)


def load(rel):
    return json.loads((ROOT / rel).read_text(encoding="utf-8"))


site = load("src/data/site.json")
store = load("src/data/episodes.json")
broadcasts = load("src/data/broadcasts.json")["upcoming"]
eps = store["episodes"]

# ── 1. Data ──────────────────────────────────────────────
ids = [e.get("youtube_id") for e in eps]
for vid in {i for i in ids if ids.count(i) > 1}:
    fail(f"duplicate episode record for video {vid}")
today = dt.date.today()
published = {}
for e in eps:
    vid = e.get("youtube_id", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid or ""):
        fail(f"invalid YouTube ID {vid!r}")
    if e.get("status") not in ("published", "review"):
        fail(f"{vid}: status must be 'published' or 'review'")
    if e.get("status") == "published":
        published[vid] = e
        for field in ("title", "date"):
            if not e.get(field):
                fail(f"{vid}: published episode is missing {field}")
        try:
            if dt.date.fromisoformat(e["date"]) > today:
                fail(f"{vid}: published date {e['date']} is in the future")
        except (KeyError, ValueError):
            fail(f"{vid}: date must be YYYY-MM-DD")
        if not all((ROOT / f"assets/img/episodes/{vid}{sfx}.webp").exists() for sfx in ("", "-480")):
            fail(f"{vid}: missing thumbnail assets/img/episodes/{vid}.webp (run scripts/fetch_thumbnails.py)")
review = {e["youtube_id"] for e in eps if e.get("status") == "review"}

# ── 2. Imports are idempotent and never overwrite edits ──
spec = importlib.util.spec_from_file_location("importer", ROOT / "scripts/import_content.py")
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)
for batch_file in sorted((ROOT / "content/imports").glob("*.json")):
    batch = json.loads(batch_file.read_text(encoding="utf-8"))
    trial = copy.deepcopy(store)
    added, filled, _, _ = importer.merge(trial, batch)
    if added or filled:
        fail(f"{batch_file.name}: re-running would add {len(added)} records and fill {len(filled)} fields; run the import and commit")
    if json.dumps(trial, sort_keys=True) != json.dumps(store, sort_keys=True):
        fail(f"{batch_file.name}: re-running the import would change episodes.json")
    edited = copy.deepcopy(store)
    if edited["episodes"]:
        target = edited["episodes"][0]
        target["title"] = "EDITOR CHANGED THIS"
        target["summary"] = "Editor summary"
        importer.merge(edited, batch)
        if target["title"] != "EDITOR CHANGED THIS" or target["summary"] != "Editor summary":
            fail(f"{batch_file.name}: import overwrote an editor's change")

# ── 3. Build and inspect the output ──────────────────────
out = pathlib.Path(tempfile.mkdtemp()) / "site"
subprocess.run([sys.executable, str(ROOT / "scripts/build.py"), str(out)], check=True, stdout=subprocess.DEVNULL)


class Links(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs, self.ids = [], set()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if a.get("id"):
            self.ids.add(a["id"])
        for k in ("href", "src"):
            if a.get(k):
                self.refs.append(a[k])


pages = {p.name: p.read_text(encoding="utf-8") for p in out.glob("*.html")}
parsed = {}
for name, text in pages.items():
    p = Links()
    p.feed(text)
    parsed[name] = p

verified_social = {s["url"] for s in site["social"].values() if s.get("verified")}
for name, text in pages.items():
    if name == "404.html":
        continue
    for ref in parsed[name].refs:
        if ref.startswith(("http://", "https://", "mailto:", "tel:", "data:")):
            continue
        path, _, frag = ref.partition("#")
        path = path.split("?")[0] or name
        if not (out / path).exists():
            fail(f"{name}: broken link {ref}")
        elif frag and path.endswith(".html") and frag not in parsed.get(path, Links()).ids:
            fail(f"{name}: link {ref} points to a missing anchor")
    # Replay buttons and players inside an episode block must use that episode's ID.
    for m in re.finditer(r'data-episode="([\w-]+)"(.*?)(?=data-episode="|</main>)', text, re.S):
        vid, block = m.group(1), m.group(2)
        if vid not in published:
            fail(f"{name}: episode block for unpublished video {vid}")
        for other in re.findall(r'youtube\.com/watch\?v=([\w-]{11})', block):
            if other != vid and other not in review | set(published):
                fail(f"{name}: unknown video {other} inside episode {vid}")
        for other in re.findall(r'data-(?:yt|watch)="([\w-]+)"', block):
            if other != vid:
                fail(f"{name}: player/button for {other} inside episode {vid}")
    # Review records may only appear as a 'continues from' link on YouTube.
    for vid in review:
        for m in re.finditer(re.escape(vid), text):
            ctx = text[max(0, m.start() - 200):m.start()]
            if 'class="episode-related"' not in ctx:
                fail(f"{name}: unpublished video {vid} appears on the page")
    for url in re.findall(r'https://(?:www\.)?(?:facebook|tiktok|instagram)\.com[^"\s<]*', text):
        if html.unescape(url) not in verified_social:
            fail(f"{name}: unverified social link {url}")
    for url in re.findall(r'https://wa\.me/[^"\s<]*', text):
        if url != site["whatsapp"]["link"]:
            fail(f"{name}: WhatsApp link {url} differs from site.json")
    if "Watch live" in text and not broadcasts:
        fail(f"{name}: says 'Watch live' but no broadcast is confirmed")

for vid in published:
    if f'data-yt="{vid}"' not in pages.get("watch.html", ""):
        fail(f"watch.html: published episode {vid} has no player")

# ── 4. Questions Worker (Cloudflare D1) ──────────────────
WORKER = ROOT / "worker"
questions = site.get("questions", {})
endpoint = (questions.get("endpoint") or "").strip()
contact_html = pages.get("contact.html", "")
if WORKER.exists():
    cfg = tomllib.loads((WORKER / "wrangler.toml").read_text(encoding="utf-8"))
    wvars = cfg.get("vars", {})
    d1 = (cfg.get("d1_databases") or [{}])[0]
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", d1.get("database_id", "")):
        fail("worker/wrangler.toml: d1_databases[0].database_id is not a UUID")
    if wvars.get("PRIVACY_VERSION") != questions.get("privacy_version"):
        fail("PRIVACY_VERSION in worker/wrangler.toml must equal questions.privacy_version in src/data/site.json")
    u = urlparse(site["site_url"])
    allowed = [o.strip() for o in wvars.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
    if f"{u.scheme}://{u.netloc}" not in allowed:
        fail(f"worker/wrangler.toml ALLOWED_ORIGINS must include the website origin {u.scheme}://{u.netloc}")
    if any(not o.startswith("https://") and not o.startswith("http://localhost") for o in allowed):
        fail("worker/wrangler.toml ALLOWED_ORIGINS must be https (localhost excepted)")
    # Migrations: 0001_, 0002_, ... with no gaps, never empty.
    nums = []
    for f in sorted((WORKER / "migrations").glob("*.sql")):
        m = re.fullmatch(r"(\d{4})_[a-z0-9_]+\.sql", f.name)
        if not m:
            fail(f"worker/migrations/{f.name}: name must look like 0001_description.sql")
        else:
            nums.append(int(m.group(1)))
        if not f.read_text(encoding="utf-8").strip():
            fail(f"worker/migrations/{f.name} is empty")
    if nums != list(range(1, len(nums) + 1)):
        fail(f"worker migrations must be numbered 0001.. with no gaps, found {nums}")
    # Code rules that keep visitors' data safe.
    for f in sorted((WORKER / "src").glob("*.js")):
        text = f.read_text(encoding="utf-8")
        if re.search(r"console\.(log|info|debug|warn)\b", text):
            fail(f"worker/src/{f.name}: console.log/info/debug/warn is not allowed (it could write visitor data to logs)")
        for m in re.finditer(r"console\.error\(([^)]*)\)", text):
            # Allowed: a fixed message, optionally with the error's class name (err && err.name). Anything else is suspect.
            args = re.sub(r"'[^']*'|\"[^\"]*\"", "", m.group(1)).replace("err && err.name", "")
            if re.search(r"\b(body|question|name|contact|email|text|json|request|q|checked|env)\b", args):
                fail(f"worker/src/{f.name}: console.error must not log request data")
        if re.search(r"\.prepare\(\s*`[^`]*\$\{", text) or re.search(r"\.prepare\([^)]*\+", text):
            fail(f"worker/src/{f.name}: SQL must use bound parameters, never string building")
    # No secrets in the folder.
    for f in WORKER.rglob("*"):
        if f.is_file() and not set(f.parts) & {"node_modules", ".wrangler", "backups"} and f.suffix in {".js", ".toml", ".json", ".sql", ".md", ".sh"}:
            text = f.read_text(encoding="utf-8", errors="ignore")
            if re.search(r"(eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{30,}|cfut_[A-Za-z0-9]{20,}|RATE_LIMIT_SECRET\s*=\s*[\"'][^\"']{16,})", text):
                fail(f"{f.relative_to(ROOT)}: looks like it contains a secret")
    # The Worker's own tests (needs Node 22+). Skipped, loudly, where Node is missing.
    node = shutil.which("node")
    if node:
        run = subprocess.run([node, "--test", "worker/test/worker.test.js"], cwd=ROOT, capture_output=True, text=True)
        if run.returncode != 0:
            fail("worker tests failed:\n" + "\n".join(l for l in (run.stdout + run.stderr).splitlines() if l.startswith(("not ok", "# fail", "#   ")) or "Error" in l)[:1500])
    else:
        print("note: node not found, worker tests skipped")

# The form is on the Contact page only when an endpoint is configured, and then it must be complete.
if endpoint:
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(:\d+)?(/[A-Za-z0-9._~/-]*)?", endpoint):
        fail("site.json questions.endpoint must be a plain https URL")
    if f'data-endpoint="{endpoint}"' not in contact_html or 'id="question-form"' not in contact_html:
        fail("contact.html is missing the question form although an endpoint is configured")
    if 'name="consent"' not in contact_html or 'href="privacy.html"' not in contact_html:
        fail("question form must include the consent checkbox and a link to the privacy notice")
    if "privacy.html" not in pages:
        fail("privacy.html is missing")
elif 'id="question-form"' in contact_html or 'data-endpoint=' in contact_html:
    fail("contact.html shows the question form but no endpoint is configured")

if errors:
    print("FAILED")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print(f"OK: {len(published)} published, {len(review)} in review, {len(pages)} pages checked, imports idempotent, "
      f"question form {'ON' if endpoint else 'off (no endpoint yet)'}")
