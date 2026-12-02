# Type stubs for geotini. The package runs on Python 3.6 and newer, so the
# types live here rather than in the code.
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

__version__: str
__all__: List[str]

#: 'native' when a function comes from the compiled geotini._native, else 'pure'.
implementation: str

Position = Sequence[float]
#: A GeoJSON geometry (or Feature) mapping, or any object with __geo_interface__.
Geometry = Union[Mapping[str, Any], Any]

class GeotiniError(ValueError):
    """A geotini string was refused. ``code`` is one of the codes in SPEC.md section 14."""

    code: str
    def __init__(self, code: str, message: Optional[str] = ...) -> None: ...

def encode(
    geometry: Geometry,
    precision: int = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: bool = ...,
    favor: Optional[str] = ...,
) -> str:
    """A GeoJSON geometry, [lng, lat(, z(, m))], to a geotini string.

    favor is None, 'size' or 'speed'.
    """

def decode(s: str) -> Dict[str, Any]:
    """A geotini string to a GeoJSON geometry dict. Raises GeotiniError."""

def encode_line(
    points: Sequence[Position],
    precision: int = ...,
    z_precision: Optional[int] = ...,
    m_precision: Optional[int] = ...,
    checksum: bool = ...,
    favor: Optional[str] = ...,
) -> str:
    """[[lat, lng], ...] to a geotini LineString string."""

def decode_line(s: str) -> List[List[float]]:
    """A geotini LineString string to [[lat, lng], ...]. Raises GeotiniError."""
