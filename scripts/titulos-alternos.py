#!/usr/bin/env python3
"""Títulos alternos para el buscador: el original en inglés y el de España de cada película (TMDB).

    python scripts/titulos-alternos.py            # solo dice cuántas encontraría
    python scripts/titulos-alternos.py --aplicar  # los guarda en el catálogo (campo "aka")

Así, quien busca "Bad Moms Christmas" o "El gran desmadre" encuentra "La Navidad de las madres
rebeldes". Solo llena las que aún no tienen "aka"; la búsqueda en TMDB usa el título de la búsqueda
del lote (el inglés) cuando lo hay, y si no, el del catálogo con su año.
"""
import html
import importlib.util
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "scripts"))
import kp_poster  # noqa: E402
import time  # noqa: E402
import urllib.error  # noqa: E402

_abrir_original = kp_poster._abrir


def _abrir_con_paciencia(url):
    # TMDB responde 429 si se le pregunta muy seguido: se espera y se reintenta.
    for intento in range(6):
        try:
            return _abrir_original(url)
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise
            time.sleep(5 * (intento + 1))
    return _abrir_original(url)


kp_poster._abrir = _abrir_con_paciencia

spec = importlib.util.spec_from_file_location("lote", REPO / "scripts/upload-batch10.py")
lote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lote)


def norma(t):
    t = unicodedata.normalize("NFD", t.lower())
    return re.sub(r"[^a-z0-9]+", " ", "".join(c for c in t if unicodedata.category(c) != "Mn")).strip()


# Título del catálogo -> búsqueda en TMDB de su lote (la más fiable: es la que dio el póster).
busqueda = {}
for ruta in sorted((REPO / "scripts").glob("upload-batch*.py")):
    texto = ruta.read_text(encoding="utf-8")
    for titulo, buscar, anio in re.findall(r"^\s*\((?:'[^']*'|\"[^\"]*\"), ('[^']*'|\"[^\"]*\"), ('[^']*'|\"[^\"]*\"), (\d{4}),", texto, re.M):
        busqueda[(titulo[1:-1], int(anio))] = buscar[1:-1]


def ficha(mid, idioma):
    m = re.search(r"<title>(.*?) \((\d{4})\)", kp_poster._abrir(f"{kp_poster.WEB}/movie/{mid}?language={idioma}"))
    return (html.unescape(m.group(1)).strip(), int(m.group(2))) if m else (None, 0)


def buscar_id(m):
    """La ficha de TMDB de la película: la del lote si la búsqueda de su lote es inequívoca; si no,
    entre los primeros resultados, la que en español de México se llama igual y es del mismo año (±1)."""
    q = busqueda.get((m["title"], m["year"]))
    if q and q.lower().startswith("tmdb:"):
        return q[5:].strip()
    if q:
        cand = kp_poster.candidatos(q, m["year"])
        if cand and cand[0][0] >= 4 and not (len(cand) > 1 and cand[1][0] == cand[0][0]):
            return cand[0][1]
    pagina = kp_poster._abrir(f"{kp_poster.WEB}/search/movie?query={kp_poster.urllib.parse.quote(m['title'])}&year={m['year']}")
    for mid in list(dict.fromkeys(re.findall(r'href="/movie/(\d+)', pagina)))[:4]:
        nombre, anio = ficha(mid, "es-MX")
        if nombre and norma(nombre) == norma(m["title"]) and abs(anio - m["year"]) <= 1:
            return mid
    return None


def alternos(m):
    try:
        mid = buscar_id(m)
        if not mid:
            return m["id"], None
        vistos = {norma(m["title"])}
        aka = []
        for idioma in ("en-US", "es-ES"):
            t, _ = ficha(mid, idioma)
            if t and norma(t) not in vistos:
                vistos.add(norma(t))
                aka.append(t)
        return m["id"], aka
    except Exception:
        return m["id"], None


cat = lote.json.loads(lote.CATALOG_PATH.read_text(encoding="utf-8-sig"))
faltan = [m for m in cat["movies"] if "aka" not in m and m.get("stream")]
print(f"Sin títulos alternos: {len(faltan)}", flush=True)
total = 0
# De a poco y guardando cada tanda: TMDB limita las consultas y así una caída no pierde lo hecho.
for i in range(0, len(faltan), 40):
    with ThreadPoolExecutor(2) as ex:
        encontrados = {k: v for k, v in ex.map(alternos, faltan[i:i + 40]) if v is not None}
    total += len(encontrados)
    print(f"  {min(i + 40, len(faltan))}/{len(faltan)}: {total} encontradas", flush=True)
    if "--aplicar" in sys.argv and encontrados:
        def mutar(c, encontrados=encontrados):
            for m in c["movies"]:
                if m["id"] in encontrados and "aka" not in m:
                    m["aka"] = encontrados[m["id"]]
        lote.save_catalog(mutar)
print(f"Listo: {total} con títulos alternos." + ("" if "--aplicar" in sys.argv else " (sin --aplicar no se guardó nada)"))
