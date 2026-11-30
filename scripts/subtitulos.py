#!/usr/bin/env python3
"""Saca los subtítulos en español de los originales y los publica para la app.

    python scripts/subtitulos.py              # qué haría
    python scripts/subtitulos.py --aplicar    # escribe subs/*.vtt y los pone en el catálogo
    python scripts/subtitulos.py --todas      # rehace también las que ya tienen subtítulos

Cada original se busca en la carpeta de Telegram y en E:\\KinoPulse_Backup\\originales. Se
reconoce qué película es por los lotes (scripts/upload-batch*.py) y, si no está en ninguno, por
el año y las palabras del nombre. De cada uno salen hasta dos pistas en español:

  forzados   solo las partes en otro idioma (un alienígena, un diálogo en japonés…). La app los
             enciende sola: sin ellos esas escenas no se entienden.
  completos  todo el diálogo, para quien los quiera; empiezan apagados.

Una pista es «forzada» si lo dice su marca o su título, o si tiene muchas menos líneas que la
completa. Los .vtt van al repositorio (subs/) y la app los lee de raw.githubusercontent, igual
que el catálogo, así que aparecen sin actualizar la app.
"""
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SUBS = REPO / "subs"
RAW = "https://raw.githubusercontent.com/Criss-paz/kinopulse-app/main/subs"
CARPETAS = [Path(r"C:\Users\DELL\Downloads\Telegram Desktop"), Path(r"E:\KinoPulse_Backup\originales")]
VIDEO = (".mp4", ".mkv", ".avi", ".m4v")
TEXTO = ("subrip", "mov_text", "ass", "ssa", "webvtt")
MIN_COMPLETOS = 250  # líneas: menos que esto no es una pista de diálogo completa

spec = importlib.util.spec_from_file_location("lote", REPO / "scripts" / "upload-batch10.py")
lote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lote)


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    vacias = {"the", "and", "del", "los", "las", "una", "dual", "lat", "latino", "1080p", "720p", "2160p",
              "mp4", "mkv", "www", "bluray", "ingles", "subt", "cinecalidad", "x265", "hdr"}
    return {w for w in re.split(r"[^a-z0-9]+", s) if len(w) > 2 and w not in vacias and not w.isdigit()}


def por_lotes():
    """Nombre de archivo -> (título, año, id a reemplazar) según los lotes."""
    mapa = {}
    for ruta in sorted((REPO / "scripts").glob("upload-batch*.py")):
        if ruta.name == "upload-batch10.py":
            continue
        s = importlib.util.spec_from_file_location(ruta.stem.replace("-", "_"), ruta)
        m = importlib.util.module_from_spec(s)
        s.loader.exec_module(m)
        for e in m.lote.BATCH:
            mapa[e[0]] = (e[1], e[3], e[6])
    return mapa


def pelicula_de(archivo, catalogo, lotes):
    if archivo in lotes:
        titulo, anio, rid = lotes[archivo]
        if rid:
            return next((m for m in catalogo if m["id"] == rid), None)
        return next((m for m in catalogo if m["title"] == titulo and m["year"] == anio), None)
    anio = re.search(r"(19|20)\d\d", archivo)
    if not anio:
        return None
    palabras = norm(archivo)
    cand = []
    for m in catalogo:
        if m["year"] != int(anio.group()):
            continue
        comunes = palabras & norm(m["title"])
        if comunes and len(comunes) >= min(2, len(norm(m["title"]))):
            cand.append((len(comunes), m))
    cand.sort(key=lambda x: -x[0])
    # Dos con el mismo puntaje: no se adivina.
    if not cand or (len(cand) > 1 and cand[0][0] == cand[1][0]):
        return None
    return cand[0][1]


def pistas(ruta):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "s", "-show_entries",
                          "stream=index,codec_name:stream_tags=language,title:stream_disposition=forced",
                          "-of", "json", str(ruta)], capture_output=True, text=True, encoding="utf-8").stdout
    res = []
    for n, s in enumerate(json.loads(out or "{}").get("streams", [])):
        tags = s.get("tags", {})
        lang = (tags.get("language") or "").lower()
        titulo = (tags.get("title") or "").lower()
        if s.get("codec_name") not in TEXTO:
            continue
        if lang not in ("spa", "es", "esp", "lat", "") and "lat" not in titulo and "esp" not in titulo:
            continue
        if lang == "" and not ("lat" in titulo or "esp" in titulo or "forz" in titulo):
            continue
        res.append({"n": n, "titulo": titulo, "forzada": bool(s.get("disposition", {}).get("forced")) or "forz" in titulo})
    return res


def a_vtt(ruta, numeros):
    """Todas las pistas pedidas en una sola lectura del archivo (en un disco USB, leerlo una vez
    por pista multiplicaba el tiempo). Devuelve {número: texto webvtt}."""
    if not numeros:
        return {}
    with tempfile.TemporaryDirectory() as tmp:
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(ruta)]
        for n in numeros:
            cmd += ["-map", f"0:s:{n}", "-f", "webvtt", str(Path(tmp) / f"{n}.vtt")]
        subprocess.run(cmd, capture_output=True)
        res = {}
        for n in numeros:
            f = Path(tmp) / f"{n}.vtt"
            res[n] = f.read_text(encoding="utf-8", errors="replace") if f.exists() else ""
        return res


def lineas(vtt):
    return vtt.count("-->")


def main():
    aplicar = "--aplicar" in sys.argv
    catalogo = json.loads((REPO / "src/data/catalog.json").read_text(encoding="utf-8-sig"))["movies"]
    lotes = por_lotes()
    SUBS.mkdir(exist_ok=True)
    nuevos = {}
    for carpeta in CARPETAS:
        if not carpeta.is_dir():
            print(f"(no está {carpeta})")
            continue
        for ruta in sorted(carpeta.iterdir()):
            if ruta.suffix.lower() not in VIDEO:
                continue
            m = pelicula_de(ruta.name, catalogo, lotes)
            if not m or m["id"] in nuevos or (m.get("subtitles") and "--todas" not in sys.argv):
                continue
            candidatas = []
            encontradas = pistas(ruta)
            textos = a_vtt(ruta, [p["n"] for p in encontradas])
            for p in encontradas:
                vtt = textos.get(p["n"], "")
                if lineas(vtt) >= 3:
                    candidatas.append({**p, "vtt": vtt, "lineas": lineas(vtt)})
            # Subtítulos sueltos junto al video (Pelicula.1080P_Track05.srt): mismo nombre al principio.
            base = ruta.stem.lower()
            for suelto in sorted(carpeta.iterdir()):
                if suelto.suffix.lower() in (".srt", ".ass", ".ssa", ".vtt") and suelto.name.lower().startswith(base):
                    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(suelto), "-f", "webvtt", "-"],
                                       capture_output=True, text=True, encoding="utf-8", errors="replace")
                    if lineas(r.stdout) >= 3:
                        candidatas.append({"n": suelto.name, "titulo": suelto.name.lower(), "vtt": r.stdout,
                                           "lineas": lineas(r.stdout), "forzada": "forz" in suelto.name.lower()})
            if not candidatas:
                continue
            completa = max(candidatas, key=lambda p: p["lineas"])
            if completa["lineas"] < MIN_COMPLETOS or completa["forzada"]:
                completa = None
            forzadas = [p for p in candidatas if p is not completa and
                        (p["forzada"] or (completa and p["lineas"] < completa["lineas"] * 0.35)
                         or (not completa and p["lineas"] < MIN_COMPLETOS))]
            forzada = max(forzadas, key=lambda p: p["lineas"]) if forzadas else None
            subs = []
            if forzada:
                (SUBS / f"{m['id']}.forzados.vtt").write_text(forzada["vtt"], encoding="utf-8") if aplicar else None
                subs.append({"lang": "es-forzados", "label": "Español (solo otros idiomas)", "src": f"{RAW}/{m['id']}.forzados.vtt", "default": True})
            if completa:
                (SUBS / f"{m['id']}.es.vtt").write_text(completa["vtt"], encoding="utf-8") if aplicar else None
                subs.append({"lang": "es", "label": "Español (completos)", "src": f"{RAW}/{m['id']}.es.vtt"})
            if subs:
                nuevos[m["id"]] = subs
                print(f"{m['id']} {m['title']} ({m['year']}): "
                      f"{'forzados ' + str(forzada['lineas']) + ' líneas' if forzada else 'sin forzados'}, "
                      f"{'completos ' + str(completa['lineas']) if completa else 'sin completos'}  <- {ruta.name}")
    print(f"\n{len(nuevos)} películas con subtítulos ({sum(1 for s in nuevos.values() if s[0].get('default'))} con forzados)")
    if aplicar and nuevos:
        def poner(cat):
            for m in cat["movies"]:
                if m["id"] in nuevos:
                    m["subtitles"] = nuevos[m["id"]]
        lote.save_catalog(poner)
        print("Catálogo actualizado.")


if __name__ == "__main__":
    main()
