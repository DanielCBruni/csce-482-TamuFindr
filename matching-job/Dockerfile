FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY config.py image_cleanup.py image_similarity.py main.py models.py scoring.py ./

USER nobody

CMD ["python", "main.py"]
