# Fake XMEye / Dahua DVR RTSP front-end for dev/test (see dvr_sim.py).
FROM python:3.13.3-alpine3.20
RUN adduser -D -u 10001 dvr
WORKDIR /app
COPY dvr_sim.py .
USER 10001
EXPOSE 554
# Binds :554 as non-root: compose sets net.ipv4.ip_unprivileged_port_start=0 for this container.
ENV DVR_LISTEN_PORT=554
HEALTHCHECK --interval=10s --timeout=3s CMD python3 -c "import socket;socket.create_connection(('127.0.0.1',554),2)"
ENTRYPOINT ["python3", "-u", "/app/dvr_sim.py"]
