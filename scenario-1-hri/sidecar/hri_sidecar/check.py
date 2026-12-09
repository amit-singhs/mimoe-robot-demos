"""`python -m hri_sidecar --check`: tests each link from this app to the robot and
says which one is broken. Never prints secret values."""

from __future__ import annotations

from typing import Optional

import requests

from .client import explain_exception, explain_response


def _get(http: requests.Session, url: str, headers: dict):
    try:
        r = http.get(url, headers=headers, timeout=8)
    except requests.RequestException as e:
        return None, e
    try:
        return r, r.json()
    except ValueError:
        return r, None


def run_check(base: str, api_key: Optional[str]) -> int:
    base = base.rstrip("/")
    http = requests.Session()
    http.trust_env = False  # same as the app: local network, no proxy
    headers = {"x-api-key": api_key} if api_key else {}
    ok = True
    print(f"Mim URL: {base}")
    print(f"HRI_API_KEY: {'set' if api_key else 'not set'}\n")

    # 1. mimOE + mim up?
    r, body = _get(http, f"{base}/healthcheck", {})
    if r is None:
        print(f"[1] mim reachable ........ NO\n    {explain_exception(body, base)}")
        return 1
    if not (isinstance(body, dict) and body.get("status") == "ok"):
        print(f"[1] mim reachable ........ NO\n    {explain_response(r, base)}")
        return 1
    print(f"[1] mim reachable ........ yes ({body.get('mim')} {body.get('version', '')})")
    if body.get("auth_required") and not api_key:
        print("    the mim requires a key but HRI_API_KEY isn't set in .env")

    # 2. key accepted?
    r, body = _get(http, f"{base}/status", headers)
    if r is None or not isinstance(body, dict) or r.status_code != 200:
        print("[2] key accepted ......... NO")
        print(f"    {explain_response(r, base) if r is not None else explain_exception(body, base)}")
        return 1
    print(f"[2] key accepted ......... yes (phase: {body.get('phase')}, accepting commands: {body.get('accepting_commands')})")

    # 3. can the mim find and reach task-skills?
    r, diag = _get(http, f"{base}/diagnostics", headers)
    if r is None or r.status_code == 404 or not isinstance(diag, dict):
        print("[3] task-skills ........... unknown: this mim build has no /diagnostics. Run: npm run mim:redeploy")
        return 1
    ts = diag.get("task_skills") or {}
    how = "TASK_SKILLS_URL from .env" if diag.get("task_skills_url_set") else (
        "mimOE discovery" + ("" if diag.get("insight_key_set") else " (INSIGHT_API_KEY not set!)"))
    if not ts.get("found"):
        ok = False
        print(f"[3] task-skills found .... NO (via {how})\n    {ts.get('error', '')}")
        print("    Set TASK_SKILLS_URL in .env (e.g. http://<simulator-laptop-ip>:8083/api/task-skills/v1),"
              " then npm run mim:redeploy")
    else:
        print(f"[3] task-skills found .... yes: {ts.get('url')} ({ts.get('where')}, via {how})")
        if ts.get("reachable"):
            print(f"[4] task-skills answers .. yes (HTTP {ts.get('http')})")
        else:
            ok = False
            print(f"[4] task-skills answers .. NO from the mim: {ts.get('error') or 'HTTP ' + str(ts.get('http'))}")
            print("    Check the IP/port in TASK_SKILLS_URL, that both machines are on the same network,"
                  " and that the simulator laptop's firewall allows port 8083")
    print("\nAll good: pinch or say \"grip\"." if ok else "\nFix the step marked NO, then run --check again.")
    return 0 if ok else 1
