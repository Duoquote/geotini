# Type stubs for geotini. The package runs on Python 3.1 and newer, so the
# types live here rather than in the code.
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

__version__: str
__all__: List[str]

#: 'native' when a function comes from the compiled geotini._native, else 'pure'.
implementation: str

Position = Sequence[float]
#: A GeoJSON geometry (or Feature) mapping, or any object with __geo_interface__.
Geometry = Union[Mapping[str, Any], Any]
#: False or None for no check, True for the full CRC-32C (6 characters), 'short' for 12 bits of it (2).
Checksum = Union[bool, str, None]
#: An int from 0 up, float('inf') for no limit, or None for the default.
Limit = Union[int, float, None]
#: What canonical() writes at: a precision, or a dict with the keys
#: 'precision', 'z_precision', 'm_precision' and 'checksum' (and 'favor',
#: which may only be 'size').
Target = Union[int, Mapping[str, Any]]
#: A binary value: bytes, a bytearray, or a C-contiguous memoryview, read as its raw bytes.
Value = Union[bytes, bytearray, memoryview]

class GeotiniError(ValueError):
    """A geotini string was refused. ``code`` is one of the codes in SPEC.md section 14."""

    code: str
    def __init__(self, code: str, message: Optional[str] = ...) -> None: ...

def encode(
    geometry: Geometry,
    precision: Optional[int] = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: Checksum = ...,
    favor: Optional[str] = ...,
) -> str:
    """A GeoJSON geometry, [lng, lat(, z(, m))], to a geotini string.

    precision 0 to 15 (default 5), z_precision and m_precision default to
    precision. checksum is False, True or 'short'. favor is None, 'size'
    (the canonical encoder) or 'speed'. None is the default for every
    option; any other value that isn't one of its values is a ValueError.
    """

def decode(
    s: str,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> Dict[str, Any]:
    """A geotini string to a GeoJSON geometry dict. Raises GeotiniError.

    checksum=True or 'short' requires a check. max_length (default 2^24
    characters) and max_positions (default 2^20) are the limits of SPEC.md
    section 14; a string over either is refused with LIMIT_EXCEEDED.
    """

def encode_line(
    points: Sequence[Position],
    precision: Optional[int] = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: Checksum = ...,
    favor: Optional[str] = ...,
) -> str:
    """[[lat, lng], ...] to a geotini LineString string, the one encode() writes
    for the LineString with the same positions."""

def decode_line(
    s: str,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> List[List[float]]:
    """A geotini LineString string to [[lat, lng], ...]. Raises GeotiniError."""

def canonical(
    s: str,
    *,
    to: Optional[Target] = ...,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> str:
    """The canonical string for the geometry s decodes to: at its own settings,
    or with to at a target's, encode(decode(s), favor='size', **to)."""

# The binary form (SPEC.md section 23): the bits of a string, 8 to a byte.
# Each function takes the options of its text counterpart, and max_length
# counts bytes where a value is read. A str where a value is expected, or
# bytes where a string is, is a TypeError.

def encode_bytes(
    geometry: Geometry,
    precision: Optional[int] = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: Checksum = ...,
    favor: Optional[str] = ...,
) -> bytes:
    """encode(), as a binary value: the bits of its string, 8 to a byte, then
    the value's check (4 bytes for checksum=True, 2 for 'short')."""

def decode_bytes(
    b: Value,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> Dict[str, Any]:
    """A binary value to a GeoJSON geometry dict. Raises GeotiniError."""

def encode_line_bytes(
    points: Sequence[Position],
    precision: Optional[int] = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: Checksum = ...,
    favor: Optional[str] = ...,
) -> bytes:
    """encode_line(), as a binary value."""

def decode_line_bytes(
    b: Value,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> List[List[float]]:
    """A binary LineString value to [[lat, lng], ...]. Raises GeotiniError."""

def canonical_bytes(
    b: Value,
    *,
    to: Optional[Target] = ...,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> bytes:
    """canonical() for a binary value: the canonical value for its geometry."""

def to_bytes(
    s: str,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> bytes:
    """The binary value of a string. Refuses what decode() refuses, with the same code."""

def from_bytes(
    b: Value,
    *,
    checksum: Checksum = ...,
    max_length: Limit = ...,
    max_positions: Limit = ...,
) -> str:
    """The string of a binary value. Refuses what decode_bytes() refuses, with the same code."""
