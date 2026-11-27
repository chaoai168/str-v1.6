FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Tokyo

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY comp_refresh ./comp_refresh
COPY schema ./schema

ENTRYPOINT ["python", "-m", "comp_refresh.cli"]
CMD ["estimate"]
