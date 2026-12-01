import numpy as np


def image_similarity(left, right, left_model: str | None, right_model: str | None) -> float | None:
    """Return a nonnegative cosine score for compatible stored embeddings."""
    if not left_model or not left_model.strip() or left_model != right_model:
        return None
    if not isinstance(left, list) or not isinstance(right, list) or not left or len(left) != len(right):
        return None

    left_unit = _unit_vector(left)
    right_unit = _unit_vector(right)
    if left_unit is None or right_unit is None:
        return None
    return float(np.clip(np.dot(left_unit, right_unit), 0.0, 1.0))


def _unit_vector(values: list) -> np.ndarray | None:
    if any(type(value) not in (int, float) for value in values):
        return None
    try:
        vector = np.asarray(values, dtype=np.float64)
    except OverflowError:
        return None
    if not np.isfinite(vector).all():
        return None

    # Scale before taking the norm so finite JSON numbers cannot overflow it.
    scale = np.max(np.abs(vector))
    if scale == 0:
        return None
    scaled = vector / scale
    return scaled / np.linalg.norm(scaled)
