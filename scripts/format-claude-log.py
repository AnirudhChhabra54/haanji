#!/usr/bin/env python3
"""Format Claude Code stream-json output into crisp, readable live logs."""
import json
import sys
from datetime import datetime


def ts() -> str:
    return datetime.now().strftime("%H:%M:%S")


def shorten(value: object, limit: int = 140) -> str:
    s = str(value).replace("\n", " ").strip()
    return s if len(s) <= limit else s[: limit - 3] + "..."


def fmt_tool_input(name: str, inp: dict) -> str:
    if not isinstance(inp, dict):
        return ""
    if name in ("Write", "Edit", "Read", "MultiEdit"):
        return str(inp.get("file_path") or inp.get("path") or "")
    if name == "Bash":
        return shorten(inp.get("command", ""), 160)
    if name in ("Glob", "Grep"):
        return shorten(inp.get("pattern", "") + " " + inp.get("path", ""), 120)
    return shorten(json.dumps(inp, ensure_ascii=False), 120)


def main() -> None:
    print(f"[{ts()}] === Claude Code session started ===", flush=True)
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            evt = json.loads(line)
        except json.JSONDecodeError:
            print(f"[{ts()}] RAW: {shorten(line, 240)}", flush=True)
            continue

        etype = evt.get("type")
        if etype == "system":
            sub = evt.get("subtype", "")
            model = evt.get("model", "")
            if sub == "init":
                print(f"[{ts()}] INIT model={model} cwd={evt.get('cwd', '')}", flush=True)
            elif sub:
                print(f"[{ts()}] SYS({sub})", flush=True)
        elif etype == "assistant":
            msg = evt.get("message", {})
            for block in msg.get("content", []):
                btype = block.get("type")
                if btype == "text":
                    text = block.get("text", "").strip()
                    if text:
                        for tline in text.splitlines():
                            print(f"[{ts()}] CLAUDE: {tline}", flush=True)
                elif btype == "tool_use":
                    name = block.get("name", "unknown")
                    detail = fmt_tool_input(name, block.get("input", {}))
                    print(f"[{ts()}] TOOL -> {name}: {detail}", flush=True)
        elif etype == "user":
            msg = evt.get("message", {})
            for block in msg.get("content", []):
                if block.get("type") == "tool_result":
                    if block.get("is_error"):
                        content = block.get("content", "")
                        print(f"[{ts()}] TOOL ERR: {shorten(content, 240)}", flush=True)
        elif etype == "result":
            sub = evt.get("subtype", "")
            dur = evt.get("duration_ms")
            cost = evt.get("total_cost_usd")
            turns = evt.get("num_turns")
            is_err = evt.get("is_error", False)
            parts = [f"status={sub}"]
            if turns is not None:
                parts.append(f"turns={turns}")
            if dur is not None:
                parts.append(f"dur={dur/1000:.1f}s")
            if cost is not None:
                parts.append(f"cost=${cost:.4f}")
            tag = "FAILED" if is_err else "DONE"
            print(f"[{ts()}] === {tag}: {' '.join(parts)} ===", flush=True)
            res = evt.get("result")
            if isinstance(res, str) and res.strip():
                print(f"[{ts()}] SUMMARY: {shorten(res, 400)}", flush=True)


if __name__ == "__main__":
    main()
