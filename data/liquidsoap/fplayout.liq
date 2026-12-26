# =============================================================================
# FPlayOut Web TV — Controlador Central Liquidsoap (Gerado Automaticamente)
# Resolução: 1280x720 @ 30fps | Vídeo: 4200kbps | Áudio: 192kbps
# Buffer HLS direto: 140s (70 segmentos de 2s) | Delay forçado: 0s
# Overlay HTML queimado via RAM-disk: /dev/shm/fplayout_overlay.png (ATIVO)
# =============================================================================

settings.log.stdout := true
settings.log.level := 3

# Servidor Telnet local (127.0.0.1 apenas — segurança)
settings.server.telnet := true
settings.server.telnet.bind_addr := "127.0.0.1"
settings.server.telnet.port := 1234

# Parâmetros globais do relógio de vídeo e áudio
settings.frame.video.width := 1280
settings.frame.video.height := 720
settings.frame.video.framerate := 30
settings.frame.audio.samplerate := 48000
settings.frame.audio.channels := 2

# Fila principal controlada pelo painel FPlayOut via Telnet:
# playout_queue.push /caminho/do/arquivo.mp4
playout_queue = request.queue(id="playout_queue")

# Sinal de contingência ("Fora do Ar") — sem interrupções de clock
slate = mksafe(single(id="offline_slate", "/app/applet/public/assets/off_air.jpg"))

# Ingestão auxiliar Harbor (opcional para OBS / live externa)
# harbor_live = input.harbor("live", port=8085, password="changeme")

# Switch contínuo: se a fila esvaziar ou falhar, cai imediatamente no slate
program = fallback(track_sensitive=false, [playout_queue, slate])

# Normalização automática de loudness (EBU R128 suave)
program = normalize(target=-16.0, window=0.25, gain_min=-12.0, gain_max=8.0, program)

# Sobreposição HTML / Vinhetas / Logo / ClassInd queimada diretamente no sinal
# (lida atomicamente do arquivo PNG em RAM atualizado pelo compositor Chromium)
overlay_file = ref("/dev/shm/fplayout_overlay.png")
if file.exists(!overlay_file) then
  program = video.add_image(
    id="html_overlay",
    x=0,
    y=0,
    width=1280,
    height=720,
    file=overlay_file(),
    program
  )
end

# Comandos Telnet customizados para integração com o FPlayOut
server.register(
  namespace="fplayout",
  description="Limpa fila e pula para a próxima mídia ou Fora do Ar",
  "clear",
  fun (_) -> begin
    playout_queue.flush_and_skip()
    "OK: fila limpa e skip executado"
  end
)

server.register(
  namespace="fplayout",
  description="Corte imediato para o slate Fora do Ar",
  "offline",
  fun (_) -> begin
    playout_queue.flush_and_skip()
    "OK: corte para Fora do Ar"
  end
)

server.register(
  namespace="fplayout",
  description="Atualiza caminho do overlay HTML em RAM",
  usage="overlay_path <caminho>",
  "overlay_path",
  fun (p) -> begin
    overlay_file := p
    "OK: overlay_path atualizado para #{p}"
  end
)

server.register(
  namespace="fplayout",
  description="Status básico do controlador Liquidsoap",
  "status",
  fun (_) -> "OK: running=1280x720@30fps"
)

# Saída HLS contínua (MPEG-TS / H.264 CBR / AAC) sem #EXT-X-START e com buffer longo
hls_encoder = %ffmpeg(
  format="mpegts",
  %video(
    codec="libx264",
    width=1280,
    height=720,
    pixel_format="yuv420p",
    preset="ultrafast",
    tune="zerolatency",
    b="4200k",
    minrate="4200k",
    maxrate="4200k",
    bufsize="6300k",
    g=60,
    keyint_min=60,
    sc_threshold=0,
    x264_params="nal-hrd=cbr:filler=1:vbv-init=0.9:force-cfr=1:scenecut=0:open-gop=0"
  ),
  %audio(
    codec="aac",
    samplerate=48000,
    channels=2,
    b="192k"
  )
)

output.file.hls(
  id="fplayout_hls",
  playlist="stream_gen_1.m3u8",
  segment_duration=2.0,
  segments=70,
  segments_overhead=12,
  persist_at="/app/applet/data/hls/liquidsoap_hls.state",
  [("main", hls_encoder)],
  "/app/applet/data/hls",
  mksafe(program)
)
