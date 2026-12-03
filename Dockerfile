FROM python:3.13-slim

# yt-dlp needs a JavaScript runtime to solve YouTube's player challenges
COPY --from=denoland/deno:bin /deno /usr/local/bin/deno

WORKDIR /srv
COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir --root-user-action=ignore -r server/requirements.txt

COPY server/app server/app
COPY web web
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV DATA_DIR=/data WEB_DIR=/srv/web POT_URL=http://pot:4416 PYTHONUNBUFFERED=1
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
