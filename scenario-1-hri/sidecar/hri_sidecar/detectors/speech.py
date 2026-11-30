"""Offline speech with Vosk (Kaldi), full vocabulary, streaming.

Two kinds of voice events reach the mim:
  * keyword  — a configured keyword ("grip") seen in the *partial* result.
               Sent immediately, with keyword_match=True, so the rule
               fallback may act if the agent is slow.
  * utterance — any other complete phrase ("grab the cube", "let go").
               Sent when the phrase ends; the on-device agent interprets it.

`SpeechIntentFilter` is pure logic (no Vosk) so it can be unit-tested.
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, List, Optional

from ..sources.audio import SAMPLE_RATE, AudioSource


@dataclass
class VoiceHit:
    text: str
    confidence: float
    keyword_match: bool
    early: bool  # True when sent from a partial result


@dataclass
class SpeechIntentFilter:
    keywords: List[str] = field(default_factory=lambda: ["grip"])
    min_confidence: float = 0.55
    max_words: int = 12
    _fired_this_utterance: bool = False

    def _has_keyword(self, text: str) -> bool:
        return any(re.search(rf"\b{re.escape(k.lower())}\b", text.lower()) for k in self.keywords)

    def on_partial(self, text: str) -> Optional[VoiceHit]:
        text = text.strip()
        if not text or self._fired_this_utterance or not self._has_keyword(text):
            return None
        self._fired_this_utterance = True
        return VoiceHit(text=text, confidence=0.8, keyword_match=True, early=True)

    def on_final(self, text: str, word_confs: List[float]) -> Optional[VoiceHit]:
        text = text.strip()
        already = self._fired_this_utterance
        self._fired_this_utterance = False  # next utterance starts fresh
        if not text or already:
            return None
        words = text.split()
        conf = sum(word_confs) / len(word_confs) if word_confs else 0.0
        if conf < self.min_confidence or len(words) > self.max_words:
            return None
        return VoiceHit(text=text, confidence=round(conf, 3), keyword_match=self._has_keyword(text), early=False)


class VoskListener:
    """Runs on its own thread; calls `on_hit(VoiceHit)` and `on_partial(text)`."""

    def __init__(self, model_dir: Path, source: AudioSource, cfg: dict,
                 on_hit: Callable[[VoiceHit], None], on_partial: Callable[[str], None]):
        from vosk import KaldiRecognizer, Model, SetLogLevel

        SetLogLevel(-1)
        self._rec = KaldiRecognizer(Model(str(model_dir)), SAMPLE_RATE)
        self._rec.SetWords(True)
        self.source = source
        self.filter = SpeechIntentFilter(
            keywords=list(cfg.get("keywords", ["grip"])),
            min_confidence=float(cfg.get("min_confidence", 0.55)),
            max_words=int(cfg.get("max_words", 12)),
        )
        self.on_hit, self.on_partial = on_hit, on_partial
        self._running = False

    def start(self) -> None:
        self.source.start()
        self._running = True
        threading.Thread(target=self._loop, name="speech", daemon=True).start()

    def _loop(self) -> None:
        while self._running:
            chunk = self.source.read(timeout=0.5)
            if not chunk:
                continue
            if self._rec.AcceptWaveform(chunk):
                res = json.loads(self._rec.Result())
                confs = [w.get("conf", 0.0) for w in res.get("result", [])]
                self.on_partial("")
                hit = self.filter.on_final(res.get("text", ""), confs)
            else:
                partial = json.loads(self._rec.PartialResult()).get("partial", "")
                self.on_partial(partial)
                hit = self.filter.on_partial(partial)
            if hit:
                self.on_hit(hit)

    def stop(self) -> None:
        self._running = False
        self.source.stop()
