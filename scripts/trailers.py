#!/usr/bin/env python3
"""Busca en YouTube el tráiler de cada película y lo pone en el catálogo (campo "trailer").

    python scripts/trailers.py              # qué elegiría, sin tocar nada
    python scripts/trailers.py --aplicar    # lo escribe en el catálogo
    python scripts/trailers.py --todas      # vuelve a buscar también las que ya tienen

La app lo muestra dentro de la ficha con el reproductor de YouTube. Se prefiere el tráiler
doblado al español latino, luego en español; se descartan reseñas, resúmenes y videos largos,
y los que YouTube no deja poner dentro de otra página. Una película sin tráiler queda con
"trailer": "" para no volver a buscarla en cada lote.
"""
import importlib.util
import json
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("lote", REPO / "scripts" / "upload-batch10.py")
lote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lote)

UA = {"User-Agent": "Mozilla/5.0", "Accept-Language": "es-MX,es;q=0.9"}
MAX_SEG = 4 * 60 + 30
NO = ("resena", "review", "resumen", "explicacion", "explicado", "reaccion", "reaction", "fan made", "fanmade", "concept",
      "pelicula completa", "full movie", "escena", "clip", "making of", "detras de camaras", "analisis", "curiosidades", "datos")


def norma(t):
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def abrir(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
        return r.read().decode("utf-8", "ignore")


def segundos(texto):
    s = 0
    for parte in (texto or "99:99:99").split(":"):
        s = s * 60 + int(parte)
    return s


def videos(consulta):
    """[(id, título, segundos)] de la primera página de resultados."""
    h = abrir("https://www.youtube.com/results?hl=es&gl=MX&search_query=" + urllib.parse.quote(consulta))
    m = re.search(r"ytInitialData = (\{.*?\});</script>", h)
    if not m:
        return []
    res = []

    def recorrer(n):
        if isinstance(n, dict):
            v = n.get("videoRenderer")
            if v and "videoId" in v:
                titulo = "".join(r.get("text", "") for r in v.get("title", {}).get("runs", []))
                res.append((v["videoId"], titulo, segundos(v.get("lengthText", {}).get("simpleText"))))
                return
            for x in n.values():
                recorrer(x)
        elif isinstance(n, list):
            for x in n:
                recorrer(x)

    recorrer(json.loads(m.group(1)))
    return res


def se_puede_insertar(vid):
    # oEmbed responde 401 cuando el dueño no deja ponerlo dentro de otra página.
    try:
        abrir("https://www.youtube.com/oembed?format=json&url=" + urllib.parse.quote(f"https://www.youtube.com/watch?v={vid}"))
        return True
    except Exception:
        return False


def puntos(movie, titulo, seg):
    t = norma(titulo)
    if seg > MAX_SEG or any(n in t for n in NO):
        return None
    if not re.search(r"\b(trailer|trailers|trailer|avance|teaser)\b", t.replace("trai ler", "trailer")):
        return None
    palabras = [w for w in norma(movie["title"]).split() if len(w) >= 4 or w.isdigit()] or norma(movie["title"]).split()
    comunes = sum(w in t.split() for w in palabras)
    if comunes == 0:
        return None
    p = comunes / len(palabras) * 4
    if "latino" in t or "doblad" in t:
        p += 3
    elif "espanol" in t or "castellano" in t:
        p += 2
    elif "subtitulad" in t:
        p += 1
    if "oficial" in t or "official" in t:
        p += 1
    if str(movie["year"]) in t:
        p += 1
    # Un número de secuela que la película no tiene (Rocky 2 en la ficha de Rocky).
    for n in re.findall(r"\b([2-9])\b", t):
        if n not in norma(movie["title"]).split():
            p -= 3
    return p


def elegir(movie):
    vistos = {}
    for consulta in (f"{movie['title']} {movie['year']} tráiler español latino", f"{movie['title']} {movie['year']} trailer"):
        for orden, (vid, titulo, seg) in enumerate(videos(consulta)[:12]):
            p = puntos(movie, titulo, seg)
            if p is not None and vid not in vistos:
                vistos[vid] = (p - orden * 0.15, titulo)
        if any(p >= 7 for p, _ in vistos.values()):
            break
    for vid, (p, titulo) in sorted(vistos.items(), key=lambda kv: -kv[1][0]):
        if se_puede_insertar(vid):
            return vid, titulo
    return "", ""


def main():
    aplicar = "--aplicar" in sys.argv
    todas = "--todas" in sys.argv
    cat = json.loads(lote.CATALOG_PATH.read_text(encoding="utf-8-sig"))
    pendientes = [m for m in cat["movies"] if m.get("stream") and not m.get("legacyNotice") and (todas or "trailer" not in m)]
    print(f"{len(pendientes)} películas por buscar")
    elegidos = {}
    for i, m in enumerate(pendientes, 1):
        try:
            vid, titulo = elegir(m)
        except Exception as e:
            print(f"[{i}] {m['title']}: error {e}")
            continue
        elegidos[m["id"]] = vid
        print(f"[{i}/{len(pendientes)}] {m['title']} ({m['year']}): {vid or 'SIN TRÁILER'}  {titulo}", flush=True)
        time.sleep(0.5)
        if aplicar and len(elegidos) % 25 == 0:
            guardar(elegidos)
    if aplicar:
        guardar(elegidos)


def guardar(elegidos):
    def poner(cat):
        for m in cat["movies"]:
            if m["id"] in elegidos:
                m["trailer"] = elegidos[m["id"]]
    lote.save_catalog(poner)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
