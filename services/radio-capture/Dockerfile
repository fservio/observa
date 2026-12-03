ARG PYTHON_IMAGE=python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3
FROM ${PYTHON_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg=7:5.1.9-0+deb12u1 ca-certificates tzdata libseccomp2 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 radio && useradd -u 10001 -g radio -M -s /usr/sbin/nologin radio
WORKDIR /app
COPY capture.py decode_sandbox.py /app/
USER 10001:10001
ENTRYPOINT ["python","-B","/app/capture.py"]
CMD ["serve","--config","/config/stations.json","--spool","/data/outbox.sqlite"]
