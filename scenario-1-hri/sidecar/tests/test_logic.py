"""Unit tests for the detector logic (no camera, mic or models needed).

    cd scenario-1-hri/sidecar && python -m pytest -q
"""

from hri_sidecar.detectors.pinch import PinchTracker, pinch_ratio
from hri_sidecar.detectors.speech import SpeechIntentFilter


def hand(thumb_index_gap: float, palm: float = 100.0):
    pts = [(0.0, 0.0)] * 21
    pts[0] = (0.0, 0.0)           # wrist
    pts[9] = (0.0, -palm)         # middle-finger base
    pts[4] = (50.0, -150.0)       # thumb tip
    pts[8] = (50.0 + thumb_index_gap, -150.0)  # index tip
    return pts


def test_ratio_is_scale_invariant():
    assert abs(pinch_ratio(hand(20, 100)) - pinch_ratio(hand(40, 200))) < 1e-9


def test_pinch_needs_min_frames_and_fires_once():
    t = PinchTracker(min_frames=3)
    fired = [t.update("Right", 0.1, now=i * 0.033) for i in range(10)]
    assert fired[:2] == [None, None]
    assert fired[2] is not None and 0.6 <= fired[2] <= 1.0
    assert all(f is None for f in fired[3:])


def test_hysteresis_and_cooldown():
    t = PinchTracker(min_frames=1, cooldown_s=1.0)
    assert t.update("R", 0.1, now=0.0) is not None
    assert t.update("R", 0.30, now=0.1) is None      # between on/off: still pinched
    assert t.update("R", 0.1, now=0.2) is None       # never opened → no new pinch
    assert t.update("R", 0.5, now=0.3) is None       # opened
    assert t.update("R", 0.1, now=0.4) is None       # re-pinch inside cooldown
    assert t.update("R", 0.5, now=1.5) is None
    assert t.update("R", 0.1, now=1.6) is not None   # after cooldown


def test_jitter_does_not_fire():
    t = PinchTracker(min_frames=3)
    seq = [0.1, 0.5, 0.1, 0.5, 0.1, 0.5]
    assert all(t.update("L", r, now=i) is None for i, r in enumerate(seq))


def test_hands_are_independent():
    t = PinchTracker(min_frames=1)
    assert t.update("Left", 0.1, now=0) is not None
    assert t.update("Right", 0.1, now=0) is not None


def test_keyword_fires_early_and_final_is_suppressed():
    f = SpeechIntentFilter(keywords=["grip"])
    assert f.on_partial("") is None
    hit = f.on_partial("okay grip")
    assert hit and hit.keyword_match and hit.early
    assert f.on_partial("okay grip it") is None          # same utterance
    assert f.on_final("okay grip it", [0.9, 0.9, 0.9]) is None


def test_phrase_goes_to_agent_without_keyword_flag():
    f = SpeechIntentFilter(keywords=["grip"])
    assert f.on_partial("grab the") is None
    hit = f.on_final("grab the cube", [0.9, 0.8, 0.85])
    assert hit and not hit.keyword_match and not hit.early
    assert hit.text == "grab the cube"


def test_word_boundary_and_filters():
    f = SpeechIntentFilter(keywords=["grip"], min_confidence=0.6, max_words=5)
    assert f.on_partial("gripping story") is None                         # not the word "grip"
    assert f.on_final("gripping story", [0.9, 0.9]).keyword_match is False
    assert f.on_final("mumble", [0.3]) is None                            # low confidence
    assert f.on_final("one two three four five six", [0.9] * 6) is None   # too long
