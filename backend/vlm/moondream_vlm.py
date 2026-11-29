import io
import logging
import os
import re
import urllib.error
import urllib.request
from urllib.parse import urlparse

import moondream as md
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

load_dotenv()

logger = logging.getLogger("classificador")
logging.basicConfig(level=logging.INFO)

app = FastAPI()

MD_KEY = os.getenv("MOONDREAM_API_KEY")
if not MD_KEY:
    raise RuntimeError("Variável MOONDREAM_API_KEY não definida.")

MD_MODEL = md.vl(api_key=MD_KEY)

# Hosts permitidos para baixar imagens, ex.: ALLOWED_HOSTS="minio:9000,localhost:9000"
ALLOWED_HOSTS = {h.strip() for h in os.getenv("ALLOWED_HOSTS", "").split(",") if h.strip()}
MAX_BYTES = 10 * 1024 * 1024  # 10 MB
TIMEOUT_DOWNLOAD = 10
CONFIDENCE_THRESHOLD = 0.4

DESCRICOES_LABELS = {
    "broken_streetlight": "broken, fallen, or unlit street light pole",
    "pothole": "pothole or hole in the asphalt road",
    "garbage_accumulation": "bags of domestic trash or garbage accumulation on the street",
    "water_leak": "clean water leaking from a pipe or street",
    "broken_traffic_light": "broken, fallen, or malfunctioning traffic light",
    "fallen_branch": "tree branch already fallen on the ground",
    "clogged_drain": "clogged storm drain or blocked manhole",
    "dangerous_tree": "leaning, rotting, or dangerous tree at risk of falling",
    "damaged_sidewalk": "cracked, broken, or uneven pedestrian sidewalk",
    "construction_debris": "construction debris, bricks, concrete, or rubble on public road",
    "dangerous_branch": "tree branch still attached or hanging dangerously, or touching wires",
    "open_sewage": "open sewage, dirty wastewater flowing in the open",
    "flooding": "flooded street with deep standing water",
    "exposed_wiring": "exposed, hanging, or fallen electrical wires/cables",
    "abandoned_vehicle": "abandoned, wrecked, or stripped vehicle parked on the street",
    "not_a_problem": "normal street scene with none of the urban problems listed",
}


class ClassifyRequest(BaseModel):
    image_url: str = Field(..., min_length=1)
    labels: list[str] = Field(..., min_length=1)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    # Mantém 400 (em vez do 422 padrão) quando faltar campo ou o tipo estiver errado
    return JSONResponse(
        status_code=400,
        content={"detail": "JSON inválido: verifique os campos 'image_url' (texto) e 'labels' (lista de textos)."},
    )


class SemRedirecionamento(urllib.request.HTTPRedirectHandler):
    # Impede que um redirecionamento leve o servidor para um host não permitido
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(SemRedirecionamento)


def carregar_imagem(url: str) -> Image.Image:
    partes = urlparse(url)
    if partes.scheme not in ("http", "https") or partes.netloc not in ALLOWED_HOSTS:
        raise HTTPException(status_code=400, detail="image_url não permitida.")

    try:
        with OPENER.open(url, timeout=TIMEOUT_DOWNLOAD) as resp:
            dados = resp.read(MAX_BYTES + 1)
    except Exception:
        logger.exception("Falha ao baixar imagem: %s", url)
        raise HTTPException(status_code=502, detail="Falha ao baixar a imagem.")

    if len(dados) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Imagem muito grande.")

    try:
        return Image.open(io.BytesIO(dados)).convert("RGB")
    except (UnidentifiedImageError, Exception):
        raise HTTPException(status_code=400, detail="O conteúdo da URL não é uma imagem válida.")


def interpretar_resposta(resposta: str, labels: list[str]) -> tuple[str, float]:
    texto = resposta.lower()

    m = re.search(r"label:[\s*<]*([a-z0-9_]+)", texto)
    label = m.group(1) if m else ""
    if label not in labels:
        achados = [l for l in labels if re.search(rf"\b{re.escape(l)}\b", texto)]
        if len(achados) != 1:
            logger.warning("Resposta sem label claro: %r", resposta)
            raise HTTPException(status_code=502, detail="Resposta do modelo sem um label claro.")
        label = achados[0]

    c = re.search(r"confidence:[\s*<]*(\d*[.,]?\d+)\s*(%)?", texto)
    if not c:
        logger.warning("Resposta sem confiança: %r", resposta)
        raise HTTPException(status_code=502, detail="Resposta do modelo sem confiança.")
    conf = float(c.group(1).replace(",", "."))
    if c.group(2):
        conf /= 100
    if not 0 <= conf <= 1:
        raise HTTPException(status_code=502, detail="Confiança fora do intervalo.")

    return label, round(conf, 2)


def classificar_com_moondream(image: Image.Image, labels: list[str]) -> tuple[str, float]:
    opcoes = "\n".join(f"- {lbl}: {DESCRICOES_LABELS[lbl]}" for lbl in labels)

    prompt = (
        "Analyze this urban street image and classify it into EXACTLY ONE of the labels below.\n"
        f"{opcoes}\n\n"
        "Respond strictly in this format:\n"
        "LABEL: <chosen_label>\n"
        "CONFIDENCE: <number between 0.00 and 1.00>"
    )

    try:
        resposta = MD_MODEL.query(image, prompt)["answer"].strip()
    except Exception:
        logger.exception("Erro no modelo de IA")
        raise HTTPException(status_code=500, detail="Erro interno no modelo de IA.")

    return interpretar_resposta(resposta, labels)


@app.post("/classify")
def classify(payload: ClassifyRequest):
    labels_invalidos = [l for l in payload.labels if l not in DESCRICOES_LABELS]
    if labels_invalidos:
        raise HTTPException(status_code=400, detail=f"Labels desconhecidos: {labels_invalidos}")

    # not_a_problem entra sempre, sem duplicar
    labels = list(dict.fromkeys([*payload.labels, "not_a_problem"]))

    imagem = carregar_imagem(payload.image_url)
    label, confidence = classificar_com_moondream(imagem, labels)

    is_problem = (label != "not_a_problem") and (confidence >= CONFIDENCE_THRESHOLD)

    return {
        "label": label,
        "confidence": confidence,
        "is_problem": is_problem,
    }