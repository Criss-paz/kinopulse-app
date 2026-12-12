#!/usr/bin/env python3
"""Libera el disco sin disco de respaldo: borra de la carpeta de Telegram los originales que ya están
subidos al dataset principal y copiados en el espejo (el de la copia de las 4 a. m.) con el mismo tamaño.

    python scripts/limpiar-subidas.py            # solo lista
    python scripts/limpiar-subidas.py --borrar

Mientras no haya disco E:, esta es la limpieza: lo que queda de cada película es su vídeo publicado,
en los dos datasets. Nunca toca lo que espera subida en un lote ni lo que no se puede emparejar.
"""
import importlib.util
import json
import re
import sys
from pathlib import Path

from huggingface_hub import HfApi

REPO = Path(__file__).resolve().parent.parent
ORIGEN = Path(r"C:\Users\DELL\Downloads\Telegram Desktop")
sys.path.insert(0, str(REPO / "scripts"))
spec = importlib.util.spec_from_file_location("espejo", REPO / "scripts/mirror-hf-backup.py")
espejo_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(espejo_mod)

cat_completo = json.loads((REPO / "src/data/catalog.json").read_text(encoding="utf-8-sig"))
cat = cat_completo["movies"]
por_titulo = {(m["title"], m["year"]): m for m in cat}

# archivo -> asset publicado, solo de las películas ya en el catálogo (lo demás espera subida).
asset_de = {}
for ruta in sorted((REPO / "scripts").glob("upload-batch*.py")):
    if ruta.name == "upload-batch10.py":  # la maquinaria; su lista propia es antigua
        continue
    spec = importlib.util.spec_from_file_location(ruta.stem.replace("-", "_"), ruta)
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except SystemExit as e:
        # Un lote cuyo nombre de archivo ahora coincide con varios: sus películas se quedan, las demás no esperan.
        print(f"  (lote {ruta.name} saltado: {e})")
        continue
    for archivo, titulo, _b, anio, _c, _s, rid in mod.lote.BATCH:
        m = por_titulo.get((titulo, anio))
        hallado = m and re.search(r"kp_asset_[0-9a-f]+\.mp4", m.get("stream", ""))
        if hallado and not rid:
            asset_de[archivo] = hallado.group(0)
        else:
            asset_de.pop(archivo, None)

# Episodios de series (upload-serie.py): viven en subcarpetas; están subidos si el catálogo ya
# tiene ese episodio apuntando a su asset.
spec = importlib.util.spec_from_file_location("serie", REPO / "scripts/upload-serie.py")
serie_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serie_mod)
episodios = []
for clave, cfg in serie_mod.SERIES.items():
    en_catalogo = next((x for x in cat_completo.get("series", []) if x["id"] == cfg["id"]), {"seasons": []})
    for (t, e), ruta in serie_mod.archivos(cfg).items():
        ep = next((x for temp in en_catalogo["seasons"] if temp["n"] == t for x in temp["episodes"] if x["n"] == e), None)
        hallado = ep and re.search(r"kp_asset_[0-9a-f]+\.mp4", ep.get("stream", ""))
        episodios.append((ruta, hallado.group(0) if hallado else None))

token = espejo_mod.env("HF_TOKEN")
if not token:
    sys.exit("Falta HF_TOKEN (ponlo en el entorno o en .env).")
destino = HfApi(token=espejo_mod.env("HF_BACKUP_TOKEN") or token)
espejo = espejo_mod.env("HF_BACKUP_REPO") or f"{destino.whoami()['name']}/kp-media-mirror"
principal = espejo_mod.assets(HfApi(token=token), espejo_mod.PRINCIPAL)
copia = espejo_mod.assets(destino, espejo)

borrar, quedan = [], []
for p in sorted(ORIGEN.iterdir()):
    if p.suffix.lower() not in (".mp4", ".mkv", ".avi"):
        continue
    a = asset_de.get(p.name)
    if not a:
        quedan.append((p, "no está subida (o espera en un lote)"))
    elif a not in principal:
        quedan.append((p, f"{a} no está en el principal"))
    elif copia.get(a) != principal[a]:
        quedan.append((p, f"{a} sin copia completa en el espejo"))
    else:
        borrar.append(p)

for p, a in episodios:
    if not a:
        quedan.append((p, "episodio aún no subido"))
    elif a not in principal:
        quedan.append((p, f"{a} no está en el principal"))
    elif copia.get(a) != principal[a]:
        quedan.append((p, f"{a} sin copia completa en el espejo"))
    else:
        borrar.append(p)

gb = sum(p.stat().st_size for p in borrar) / 2**30
print(f"Se pueden borrar {len(borrar)} ({gb:.1f} GB); se quedan {len(quedan)}")
for p, por in quedan:
    print("  queda:", p.name, "->", por)
if "--borrar" in sys.argv:
    for p in borrar:
        p.unlink()
        # La carpeta del episodio (y la de la serie) se van cuando quedan vacías o solo con subtítulos.
        for carpeta in (p.parent, p.parent.parent):
            if carpeta != ORIGEN and carpeta.is_dir() and ORIGEN in carpeta.parents:
                resto = [x for x in carpeta.iterdir()]
                if all(x.is_file() and x.suffix.lower() in (".srt", ".ass", ".txt", ".nfo", ".jpg", ".png") for x in resto):
                    for x in resto:
                        x.unlink()
                    carpeta.rmdir()
    print("Borradas.")
else:
    for p in borrar:
        print("  borraría:", p.name)
