#!/usr/bin/env bash
# Reference deployment commands — DO NOT RUN until owner grants production approvals.
# Region: asia-northeast1 (Tokyo) — matches Asia/Tokyo JST workbook schedule.
set -euo pipefail

PROJECT_ID="YOUR_GCP_PROJECT"
REGION="asia-northeast1"
SERVICE_ACCOUNT="comp-refresh-sa@${PROJECT_ID}.iam.gserviceaccount.com"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/comp-refresh/worker:v1"

# 1. Build & push container image
# gcloud builds submit --tag "${IMAGE}" --project "${PROJECT_ID}"

# 2. Deploy Cloud Run Job (stateless, scale-to-zero, zero Mac dependency)
# gcloud run jobs replace deploy/cloudrun-job.yaml --region "${REGION}" --project "${PROJECT_ID}"

# 3. Cloud Scheduler jobs (Asia/Tokyo timezone; first 3 jobs are free tier)
# Daily run at 00:30 JST (after 00:05 JST rollDates() & 00:20 JST Beds24 price sync)
# gcloud scheduler jobs create http comp-refresh-daily-jst \
#   --location "${REGION}" \
#   --schedule "30 0 * * *" \
#   --time-zone "Asia/Tokyo" \
#   --uri "https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT_ID}/jobs/price-engine-comp-refresh:run" \
#   --http-method POST \
#   --oauth-service-account-email "${SERVICE_ACCOUNT}"

# Weekly relevance & stale-coverage audit (Sunday 04:00 JST)
# gcloud scheduler jobs create http comp-refresh-relevance-weekly \
#   --location "${REGION}" \
#   --schedule "0 4 * * 0" \
#   --time-zone "Asia/Tokyo" \
#   --uri "https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT_ID}/jobs/price-engine-comp-refresh:run" \
#   --http-method POST \
#   --oauth-service-account-email "${SERVICE_ACCOUNT}"
