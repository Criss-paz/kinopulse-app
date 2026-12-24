#!/usr/bin/env python3
"""Sube una serie, episodio por episodio, al mismo dataset que las películas y la agrega al catálogo
(campo "series"). Reanudable: lo que ya está subido se salta.

    python scripts/upload-serie.py loki --lista     # qué archivo es qué episodio
    python scripts/upload-serie.py loki             # sube lo que falte

Los archivos se buscan en la carpeta de Telegram (y sus subcarpetas) por el nombre de la serie y la
marca del episodio: S01E03, 1x03 o "T1 E3". Cada episodio pasa por la misma revisión que una película
(kp_video.py): lo que se vería mal se rechaza. Póster, fondo y nombres de los episodios en español
salen de TMDB.
"""
import hashlib
import html
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
os.chdir(REPO)
sys.path.insert(0, str(REPO / "scripts"))
import kp_poster  # noqa: E402

spec = importlib.util.spec_from_file_location("lote", REPO / "scripts/upload-batch10.py")
lote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lote)

# Cada serie: id fijo, título latino, cómo encontrar sus archivos, y su ficha en TMDB (tmdb:ID o búsqueda).
SERIES = {
    "loki": {
        "id": "kps_001", "title": "Loki", "archivo": r"loki", "tmdb": "Loki", "year": 2021,
        "category": "superheroes", "rating": "+13",
        "synopsis": "Tras robar el Teseracto en Avengers: Endgame, una versión alterna de Loki es capturada por la Autoridad de Variación Temporal, una organización burocrática que existe fuera del tiempo, y debe ayudar a reparar la línea temporal que él mismo alteró.",
        # Póster y fondo de TVmaze, y los títulos de Latinoamérica (Wikipedia en español): sin depender de TMDB.
        "poster": "https://static.tvmaze.com/uploads/images/original_untouched/478/1195717.jpg",
        "backdrop": "https://static.tvmaze.com/uploads/images/original_untouched/388/970215.jpg",
        "episodios": {
            1: ["Un glorioso propósito", "La variante", "Lamentis", "El evento nexus", "Un viaje hacia al misterio", "Eternamente. Siempre."],
            2: ["Ouroboros", "Quebrando a Brad", "1893", "El corazón de la AVT", "Ciencia/Ficción", "Un glorioso propósito"],
        },
    },
    "rick": {
        "id": "kps_002", "title": "Rick y Morty", "archivo": r"rick", "tmdb": "tmdb:60625", "year": 2013,
        "category": "animacion", "rating": "+16",
        "synopsis": "Rick Sánchez, un científico genial, alcohólico y sin escrúpulos, arrastra a su nieto Morty a peligrosas aventuras por otros planetas y dimensiones, mientras la familia Smith intenta sobrevivir a las consecuencias.",
        # Póster de TVmaze; fondo y nombres de los episodios (con su sinopsis) de TMDB en español de México.
        "poster": "https://static.tvmaze.com/uploads/images/original_untouched/626/1566363.jpg",
    },
    "arcane": {
        "id": "kps_003", "title": "Arcane", "archivo": r"arcane", "tmdb": "tmdb:94605", "year": 2021,
        "category": "animacion", "rating": "+16",
        "synopsis": "En medio del conflicto entre la próspera ciudad de Piltover y la oprimida ciudad subterránea de Zaun, las hermanas Vi y Powder terminan en bandos opuestos de una guerra entre tecnologías mágicas y convicciones irreconciliables.",
    },
    "visionquest": {
        "id": "kps_004", "title": "VisionQuest", "archivo": r"visionquest", "tmdb": "tmdb:213375", "year": 2026,
        "category": "superheroes", "rating": "+13",
        "synopsis": "Una versión reiniciada de Visión se esconde de quienes quieren usarlo como arma y, mientras permanece oculto, consulta a las inteligencias artificiales de su programación, entre ellas el infame Ultrón, para descubrir su verdadero propósito.",
    },
    "dexter-resurreccion": {
        "id": "kps_005", "title": "Dexter: Resurrección", "archivo": r"dexter.*resurrec", "tmdb": "tmdb:259909", "year": 2025,
        "category": "suspenso", "rating": "+18",
        "synopsis": "Dexter Morgan despierta de un coma y, al descubrir que su hijo Harrison huyó, viaja a Nueva York para encontrarlo antes de que la policía llegue a él. Allí se topa con un misterioso multimillonario que reúne a los asesinos en serie más peligrosos del país.",
    },
    "dexter-new-blood": {
        "id": "kps_006", "title": "Dexter: New Blood", "archivo": r"dexter.*new.blood", "tmdb": "tmdb:131927", "year": 2021,
        "category": "suspenso", "rating": "+18",
        "synopsis": "Diez años después de fingir su muerte, Dexter Morgan vive con otro nombre en un pequeño pueblo nevado de Nueva York, pero la llegada inesperada de su hijo Harrison y un crimen local despiertan al Pasajero Oscuro.",
    },
    "los-elegidos": {
        "id": "kps_007", "title": "Los elegidos", "archivo": r"the.chosen|el.elegido\.s\d", "tmdb": "tmdb:85077", "year": 2019,
        "category": "drama", "rating": "+13",
        "synopsis": "La vida de Jesús contada a través de quienes lo conocieron: pescadores, recaudadores de impuestos, marginados y líderes religiosos cuyas vidas cambian para siempre al cruzarse con él.",
    },
    "juego-de-tronos": {
        "id": "kps_008", "title": "Juego de tronos", "archivo": r"juego.de.tronos|game.of.thrones", "tmdb": "tmdb:1399", "year": 2011,
        "category": "fantasia", "rating": "+18",
        "synopsis": "Nueve familias nobles luchan por el control del Trono de Hierro en los Siete Reinos de Poniente, mientras un antiguo enemigo despierta más allá del Muro y una joven exiliada planea recuperar el trono de su dinastía.",
    },
    "dark": {
        "id": "kps_009", "title": "Dark", "archivo": r"^dark\.\d", "tmdb": "tmdb:70523", "year": 2017,
        "category": "ciencia_ficcion", "rating": "+16",
        "synopsis": "La desaparición de dos niños en el pequeño pueblo alemán de Winden destapa los secretos de cuatro familias y un misterio de viajes en el tiempo que abarca varias generaciones.",
    },
    "you": {
        "id": "kps_010", "title": "You", "archivo": r"^you\.\d", "tmdb": "tmdb:78191", "year": 2018,
        "category": "suspenso", "rating": "+18",
        "synopsis": "Joe Goldberg, un encantador librero de Nueva York, se obsesiona con las mujeres de las que se enamora y está dispuesto a todo, incluso a matar, para eliminar cualquier obstáculo que se interponga entre ellos.",
    },
}

MARCA = re.compile(r"(?:s(\d{1,2})[ ._-]*e(\d{1,3})|(\d{1,2})x(\d{2,3})|t(?:emporada)?[ ._-]*(\d{1,2})[ ._-]*(?:e|cap(?:itulo)?)[ ._-]*(\d{1,3}))", re.I)


def abrir(url):
    for intento in range(5):
        try:
            time.sleep(1)
            return kp_poster._abrir(url)
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise
            time.sleep(20 * (intento + 1))
    return kp_poster._abrir(url)


def ficha_tmdb(cfg):
    """(id, póster, fondo) de la serie en TMDB."""
    q = cfg["tmdb"]
    if q.lower().startswith("tmdb:"):
        mid = q[5:]
    else:
        pagina = abrir(f"{kp_poster.WEB}/search/tv?query={kp_poster.urllib.parse.quote(q)}")
        mid = None
        for cand in list(dict.fromkeys(re.findall(r'href="/tv/(\d+)', pagina)))[:5]:
            m = re.search(r"<title>(.*?) \((?:TV Series )?(\d{4})", abrir(f"{kp_poster.WEB}/tv/{cand}?language=en-US"))
            if m and kp_poster._norma(m.group(1)) == kp_poster._norma(q) and abs(int(m.group(2)) - cfg["year"]) <= 1:
                mid = cand
                break
        if not mid:
            sys.exit(f"TMDB no da una ficha segura para '{q}' ({cfg['year']}): pon \"tmdb\": \"tmdb:ID\".")
    imgs = re.findall(r'og:image" content="[^"]*/t/p/w\d+/([A-Za-z0-9]+\.jpg)', abrir(f"{kp_poster.WEB}/tv/{mid}?language=es-MX"))
    poster = f"https://image.tmdb.org/t/p/w780/{imgs[0]}" if imgs else ""
    fondo = f"https://image.tmdb.org/t/p/w1280/{imgs[-1]}" if imgs else poster
    return mid, poster, fondo


def episodios_tmdb(mid, temporada):
    """{n: (título, sinopsis)} de una temporada, en español de México."""
    pagina = abrir(f"{kp_poster.WEB}/tv/{mid}/season/{temporada}?language=es-MX")
    res = {}
    for bloque in re.split(r'<div class="card"', pagina)[1:]:
        n = re.search(r'episode_number="(\d+)"|/episode/(\d+)', bloque)
        t = re.search(r'<h3>\s*<a[^>]*>(.*?)</a>', bloque, re.S)
        o = re.search(r'<div class="overview">\s*<p>(.*?)</p>', bloque, re.S)
        if n and t:
            num = int(n.group(1) or n.group(2))
            res[num] = (html.unescape(re.sub(r"<[^>]+>", "", t.group(1))).strip(), html.unescape(re.sub(r"<[^>]+>", "", o.group(1))).strip() if o else "")
    return res


def archivos(cfg):
    """{(temporada, episodio): ruta} de los archivos de la serie."""
    res = {}
    for p in lote.TELEGRAM_DIR.rglob("*"):
        if p.suffix.lower() not in (".mp4", ".mkv", ".avi") or not re.search(cfg["archivo"], p.name, re.I):
            continue
        m = MARCA.search(p.name)
        if not m:
            print(f"  (sin marca de episodio, se ignora: {p.name})")
            continue
        t, e = [int(x) for x in m.groups() if x is not None][:2]
        res[(t, e)] = p
    return dict(sorted(res.items()))


def guardar_serie(cfg, poster, fondo, temporada, ep):
    def mutar(cat):
        lista = cat.setdefault("series", [])
        s = next((x for x in lista if x["id"] == cfg["id"]), None)
        if not s:
            s = {"id": cfg["id"], "title": cfg["title"], "year": cfg["year"], "category": cfg["category"], "rating": cfg["rating"],
                 "synopsis": cfg["synopsis"], "poster": poster, "backdrop": fondo, "seasons": []}
            lista.append(s)
        t = next((x for x in s["seasons"] if x["n"] == temporada), None)
        if not t:
            t = {"n": temporada, "episodes": []}
            s["seasons"].append(t)
            s["seasons"].sort(key=lambda x: x["n"])
        t["episodes"] = [x for x in t["episodes"] if x["n"] != ep["n"]] + [ep]
        t["episodes"].sort(key=lambda x: x["n"])
    lote.save_catalog(mutar)


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in SERIES:
        sys.exit(f"Uso: python scripts/upload-serie.py <{'|'.join(SERIES)}> [--lista]")
    cfg = SERIES[sys.argv[1]]
    eps = archivos(cfg)
    if not eps:
        sys.exit(f"No hay archivos de '{cfg['title']}' en {lote.TELEGRAM_DIR}")
    if "--lista" in sys.argv:
        for (t, e), p in eps.items():
            print(f"T{t}:E{e:<3} <- {p.relative_to(lote.TELEGRAM_DIR)}")
        return

    if cfg.get("poster") and cfg.get("backdrop") and cfg.get("episodios"):
        poster, fondo = cfg["poster"], cfg["backdrop"]
        nombres = {t: {i + 1: (n, "") for i, n in enumerate(lista)} for t, lista in cfg["episodios"].items()}
    else:
        # Lo que la config no trae (póster, fondo o nombres de episodios) sale de TMDB.
        mid, poster, fondo = ficha_tmdb(cfg)
        poster, fondo = cfg.get("poster", poster), cfg.get("backdrop", fondo)
        print(f"{cfg['title']}: TMDB {mid}")
        nombres = {t: episodios_tmdb(mid, t) for t in sorted({t for t, _ in eps})}

    from huggingface_hub import HfApi
    api = HfApi(token=lote.hf_token())
    repo_id = f"{api.whoami()['name']}/{lote.DATASET_NAME}"
    hechos = 0
    for (t, e), path in eps.items():
        cat = json.loads(lote.CATALOG_PATH.read_text(encoding="utf-8-sig"))
        s = next((x for x in cat.get("series", []) if x["id"] == cfg["id"]), None)
        ya = s and any(ep["n"] == e for temp in s["seasons"] if temp["n"] == t for ep in temp["episodes"])
        if ya:
            print(f"[T{t}:E{e}] ya está. Saltando...")
            continue
        # Un archivo que se sigue copiando a la carpeta se deja para la próxima pasada.
        # (Windows guarda la fecha original al copiar: además se mira si alguien lo tiene abierto para escribir.)
        try:
            with open(path, "r+b"):
                ocupado = False
        except OSError:
            ocupado = True
        if ocupado or time.time() - path.stat().st_mtime < 180:
            print(f"[T{t}:E{e}] se está copiando todavía. Para la próxima pasada.")
            continue
        remoto = f"kp_asset_{hashlib.sha256(f'{cfg['id']}_s{t:02d}e{e:02d}'.encode()).hexdigest()[:10]}.mp4"
        titulo, sinopsis = nombres.get(t, {}).get(e, (f"Episodio {e}", ""))
        print(f"\n[T{t}:E{e}] {titulo}")
        size_gb = path.stat().st_size / 2**30
        plan = lote.revisar(path, size_gb)
        if plan["rechazo"]:
            print(f"   RECHAZADO T{t}:E{e}: {plan['rechazo']}")
            continue
        for aviso in plan["avisos"]:
            print(f"   Aviso: {aviso}")
        audio = lote.pick_best_audio_map(path)
        secs = lote.probe(path, [], "format=duration")
        temp = f"temp_{remoto}"
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-stats", "-i", str(path), "-map", "0:v:0", "-map", audio, *plan["video"],
               "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart", temp]
        try:
            subprocess.run(cmd, check=True)
            print(f"   Subiendo {remoto}...")
            api.upload_file(path_or_fileobj=temp, path_in_repo=remoto, repo_id=repo_id, repo_type="dataset")
        except Exception as err:
            print(f"   ERROR en T{t}:E{e}: {err}")
            continue
        finally:
            if os.path.exists(temp):
                os.remove(temp)
        ep = {"n": e, "title": titulo, "duration": round(float(secs[0]) / 60) if secs else 0,
              "stream": f"https://huggingface.co/datasets/{repo_id}/resolve/main/{remoto}", "type": "mp4"}
        if sinopsis:
            ep["synopsis"] = sinopsis
        guardar_serie(cfg, poster, fondo, t, ep)
        hechos += 1
        print(f"   Guardado T{t}:E{e} ({ep['duration']} min)")
    print(f"\nSerie terminada: {hechos} episodios nuevos.")


if __name__ == "__main__":
    main()
