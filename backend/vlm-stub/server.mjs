// VLM de mentira para testar sem o Moondream (e sem API key).
// Mesmo contrato da VLM real (vlm/moondream_vlm.py):
//   POST /classify { image_url, labels } → { label, confidence, is_problem }
//
// Baixa a imagem pela URL, como a real, e escolhe o rótulo nesta ordem:
//   1. texto `LABEL=<rotulo>` gravado dentro do arquivo (as imagens do
//      test/smoke.mjs trazem isso num chunk de texto do PNG);
//   2. variável DEFAULT_LABEL (padrão pothole).
// O resultado é previsível: a mesma imagem sempre recebe o mesmo rótulo.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8000);
const DEFAULT_LABEL = process.env.DEFAULT_LABEL ?? 'pothole';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    return json(res, 200, { status: 'ok', stub: true });
  }
  if (req.method !== 'POST' || req.url !== '/classify') {
    return json(res, 404, { detail: 'not found' });
  }

  let payload;
  try {
    payload = JSON.parse((await readBody(req)).toString('utf8'));
  } catch {
    return json(res, 400, { detail: 'JSON inválido' });
  }
  const { image_url: imageUrl, labels } = payload ?? {};
  if (typeof imageUrl !== 'string' || !Array.isArray(labels) || labels.length === 0) {
    return json(res, 400, { detail: "JSON inválido: verifique 'image_url' e 'labels'." });
  }

  let image;
  try {
    const r = await fetch(imageUrl);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    image = Buffer.from(await r.arrayBuffer());
  } catch (err) {
    console.error(`falha ao baixar ${imageUrl}: ${err.message}`);
    return json(res, 502, { detail: 'Falha ao baixar a imagem.' });
  }

  const embedded = image.toString('latin1').match(/LABEL=([a-z0-9_]{1,60})/);
  const label = embedded ? embedded[1] : DEFAULT_LABEL;
  const allowed = [...labels, 'not_a_problem'];
  if (!allowed.includes(label)) {
    return json(res, 502, { detail: 'Resposta do modelo sem um label claro.' });
  }
  const confidence = 0.9;
  const isProblem = label !== 'not_a_problem';
  console.log(`classify: ${image.length} bytes → ${label} (${confidence})`);
  return json(res, 200, { label, confidence, is_problem: isProblem });
}).listen(PORT, () => console.log(`vlm-stub ouvindo em :${PORT}`));
