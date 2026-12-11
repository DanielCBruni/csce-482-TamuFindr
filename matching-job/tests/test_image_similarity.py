import pytest

from config import matching_weights
from image_similarity import image_similarity
from main import blend_scores
from scoring import qualifies_for_persistence


@pytest.mark.parametrize(("right", "expected"), [([1, 0], 1), ([0, 1], 0), ([-1, 0], 0)])
def test_cosine_scores(right, expected):
    assert image_similarity([1, 0], right, "model", "model") == pytest.approx(expected)


@pytest.mark.parametrize(("right", "model"), [
    (None, "model"), ([], "model"), ([1], "model"), ([1, 0], "other"),
    ([1, 0], None), ([0, 0], "model"), (["1", 0], "model"),
    ([True, 0], "model"), ([[1], 0], "model"), ([float("nan"), 0], "model"),
    ([float("inf"), 0], "model"), ({"x": 1}, "model"),
])
def test_incompatible_values(right, model):
    assert image_similarity([1, 0], right, "model", model) is None


@pytest.mark.parametrize("dimensions", [256, 384, 1024])
def test_vector_length_is_pair_specific(dimensions):
    vector = [1] * dimensions
    assert image_similarity(vector, vector, "model", "model") == pytest.approx(1)


def test_blend_and_threshold():
    eligible = {"eligible": True}
    assert blend_scores(0.6, None, 8, 2) == 0.6
    assert blend_scores(0.6, 1, 8, 0) == 0.6
    assert blend_scores(0.8, 0, 3, 1) == pytest.approx(0.6)
    promoted = blend_scores(0.65, 1, 8, 2)
    assert qualifies_for_persistence(promoted, eligible)
    assert not qualifies_for_persistence(promoted, {"eligible": False})
    assert not qualifies_for_persistence(blend_scores(0.8, 0, 8, 2), eligible)


@pytest.mark.parametrize(("name", "value"), [
    ("MATCH_ATTRIBUTE_WEIGHT", "0"), ("MATCH_ATTRIBUTE_WEIGHT", "bad"),
    ("MATCH_IMAGE_WEIGHT", "-1"), ("MATCH_IMAGE_WEIGHT", "inf"),
])
def test_invalid_weights(monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(SystemExit, match="Matching weights"):
        matching_weights()


def test_custom_weights(monkeypatch):
    monkeypatch.setenv("MATCH_ATTRIBUTE_WEIGHT", "3")
    monkeypatch.setenv("MATCH_IMAGE_WEIGHT", "1")
    assert matching_weights() == (3, 1)
