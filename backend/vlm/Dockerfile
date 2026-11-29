FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY moondream_vlm.py ./
USER nobody
EXPOSE 8000
CMD ["uvicorn", "moondream_vlm:app", "--host", "0.0.0.0", "--port", "8000"]
