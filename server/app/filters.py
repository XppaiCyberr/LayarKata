"""Clean up Whisper output: drop known hallucinations, collapse repeats, apply replacements."""

from __future__ import annotations

import re

_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)
_WS = re.compile(r"\s+")


def normalize(text: str) -> str:
    return _WS.sub(" ", _PUNCT.sub(" ", text.lower())).strip()


def _compile_wildcard(pattern: str) -> re.Pattern[str] | None:
    parts = [normalize(p) for p in pattern.split("*")]
    if not any(parts):
        return None
    regex = ".*".join(re.escape(p) if p else "" for p in parts)
    return re.compile(rf"^{regex}$")


class TextFilter:
    def __init__(self, blocklist: list[str], replacements: dict[str, str]):
        self.exact: set[str] = set()
        self.wildcards: list[re.Pattern[str]] = []
        for raw in blocklist or []:
            entry = raw.strip()
            if not entry:
                continue
            if "*" in entry:
                pat = _compile_wildcard(entry)
                if pat is not None:
                    self.wildcards.append(pat)
            else:
                norm = normalize(entry)
                if norm:
                    self.exact.add(norm)
        self.replacements = [
            (re.compile(rf"\b{re.escape(k)}\b", re.IGNORECASE), v) for k, v in (replacements or {}).items()
        ]

    def is_hallucination(self, text: str) -> bool:
        n = normalize(text)
        if not n:
            return True
        if n in self.exact:
            return True
        return any(p.match(n) for p in self.wildcards)

    @staticmethod
    def collapse_repeats(text: str, max_repeat: int = 2) -> str:
        """'ya ya ya ya ya' -> 'ya ya'; also handles repeated 2-4 word phrases."""
        words = text.split()
        for n in (4, 3, 2, 1):
            keys = [normalize(w) for w in words]
            out: list[str] = []
            i = 0
            while i < len(words):
                if i + n > len(words):
                    out.extend(words[i:])
                    break
                chunk = keys[i : i + n]
                reps = 1
                while keys[i + reps * n : i + (reps + 1) * n] == chunk:
                    reps += 1
                if reps > 1:
                    for r in range(min(reps, max_repeat)):
                        out.extend(words[i + r * n : i + (r + 1) * n])
                    i += reps * n
                else:
                    out.append(words[i])
                    i += 1
            words = out
        return " ".join(words)

    def apply(self, text: str) -> str:
        text = self.collapse_repeats(text.strip())
        for pat, rep in self.replacements:
            text = pat.sub(rep, text)
        if text[:1].islower():
            text = text[0].upper() + text[1:]
        return text
