import os
import sys
import time
import json
import urllib.request
import urllib.error
import threading
import tkinter as tk
import platform

# Forçar instalação/verificação da biblioteca python-vlc ao rodar
try:
    import vlc
except ImportError:
    print("\n" + "="*80)
    print(" ⚠️  Biblioteca 'python-vlc' não encontrada!")
    print(" Por favor, instale-a executando:")
    print("    pip install python-vlc")
    print(" Certifique-se também de ter o VLC Media Player oficial instalado em sua máquina.")
    print("="*80 + "\n")
    sys.exit(1)

# Nome do arquivo de configuração local externo
CONFIG_FILE = "vlc_player_config.json"
DEFAULT_URL = "http://localhost:3000"

def load_or_create_config():
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                config = json.load(f)
                if "server_url" in config:
                    return config["server_url"]
        except Exception as e:
            print(f"⚠️ Erro ao ler {CONFIG_FILE}: {e}")
    
    # Prompt inicial elegante caso não exista ou esteja corrompido
    print("\n" + "═"*70)
    print(" 🎬  SPLX PLAYOUT - CONFIGURADOR DO PLAYER NATIVO LibVLC")
    print("═"*70)
    print(f" Insira a URL do seu Servidor de Playout (Pressione ENTER para: {DEFAULT_URL}):")
    
    user_input = ""
    if sys.stdin and sys.stdin.isatty():
        try:
            user_input = input(" > ").strip()
        except Exception:
            user_input = ""
    else:
        print(f" 🤖 Ambiente não-interativo ou auto-start detectado. Usando URL padrão: {DEFAULT_URL}")
    
    server_url = user_input if user_input else DEFAULT_URL
    # Sanitizar barra no final
    if server_url.endswith("/"):
        server_url = server_url[:-1]
        
    try:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump({"server_url": server_url}, f, indent=2)
        print(f"✅ Configuração salva em '{CONFIG_FILE}'!")
    except Exception as e:
        print(f"⚠️ Não foi possível salvar arquivo de config: {e}")
        
    return server_url

def get_playout_state(server_url):
    api_url = f"{server_url}/api/overlays"
    try:
        req = urllib.request.Request(
            api_url, 
            headers={"User-Agent": "SPLX-LibVLC-Player/1.0"}
        )
        with urllib.request.urlopen(req, timeout=3) as response:
            if response.status == 200:
                return json.loads(response.read().decode("utf-8"))
    except urllib.error.URLError as e:
        pass
    except Exception as e:
        print(f"❌ Erro ao consultar API: {e}")
    return None

def format_time(seconds):
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"

def playout_loop(server_url, player, vlc_instance):
    current_video_url = None
    is_playing_state = True
    vlc_is_fullscreen = False

    last_api_print_time = 0
    connection_alerted = False

    while True:
        state = get_playout_state(server_url)
        
        if state is None:
            if not connection_alerted:
                print(f"⏳ [Aguardando] Sem resposta do Servidor Playout em: {server_url}/api/overlays")
                print("   Certifique-se de que o painel web está rodando. Tentando reconectar...")
                connection_alerted = True
                
                # Se estava tocando algo, pausa
                if player.is_playing():
                    player.pause()
            
            time.sleep(1.5)
            continue
            
        if connection_alerted:
            print("✨ [Conectado!] Sincronização restaurada com sucesso.")
            connection_alerted = False

        # Extrair dados sincronizados
        is_server_playing = state.get("isPlaying", True)
        is_break_active = state.get("isBreakActive", False)
        emergency_active = state.get("emergencyActive", False)
        
        # Identificar vídeo correto
        active_video_info = None
        if emergency_active:
            active_video_info = {
                "url": "emergency_active", 
                "title": f"🚨 ALERTA: {state.get('emergencyText', 'STANDBY EMERGENCIAL')}", 
                "duration": 0
            }
        elif is_break_active and state.get("currentBreakAsset"):
            asset = state["currentBreakAsset"]
            active_video_info = {
                "id": asset.get("id"),
                "url": asset.get("url"),
                "title": f"[BREAK/COMERCIAL] {asset.get('title')}",
                "duration": asset.get("duration", 15)
            }
        elif state.get("currentContent"):
            content = state["currentContent"]
            active_video_info = {
                "id": content.get("id"),
                "url": content.get("url"),
                "title": content.get("title"),
                "duration": content.get("duration", 300)
            }
            
        elapsed_seconds = state.get("elapsedSeconds", 0)

        # Se não há nada na grade para reproduzir
        if not active_video_info:
            if player.is_playing() or player.get_state() == vlc.State.Paused:
                print("💤 Sem programação contínua ativa na grade. Parando player local.")
                player.stop()
                current_video_url = None
            time.sleep(1.0)
            continue

        # 1. Se a URL mudou (Mudar de Conteúdo ou de Break Asset)
        video_url = active_video_info["url"]
        if video_url != current_video_url:
            print("\n" + "─"*70)
            print(f"🎬 MUDANDO CANAL: {active_video_info['title']}")
            print(f"🔗 Stream URL:   {video_url}")
            print(f"⏱️ Duração:      {format_time(active_video_info['duration'])}")
            print("─"*70)
            
            if video_url == "emergency_active":
                player.stop()
                current_video_url = video_url
            else:
                resolved_url = video_url
                import urllib.parse
                if "/api/media/stream-local" in video_url:
                    try:
                        parsed = urllib.parse.urlparse(video_url)
                        query = urllib.parse.parse_qs(parsed.query)
                        if "path" in query:
                            local_path = query["path"][0]
                            if os.path.exists(local_path):
                                resolved_url = local_path
                                print(f"⚡ [Acesso Direto] Abrindo arquivo local direto do SSD sem rede: {local_path}")
                    except Exception as e:
                        pass
                elif "/uploads/" in video_url:
                    try:
                        filename = video_url.split("/uploads/")[-1]
                        local_upload_path = os.path.join(os.getcwd(), "data", "uploads", filename)
                        if os.path.exists(local_upload_path):
                            resolved_url = local_upload_path
                            print(f"⚡ [Acesso Direto] Abrindo arquivo carregado local direto sem rede: {local_upload_path}")
                    except Exception as e:
                        pass

                # Handle strm files cleanly by resolving contents to absolute target url
                if resolved_url.endswith(".strm") and os.path.exists(resolved_url):
                    try:
                        with open(resolved_url, "r", encoding="utf-8") as f:
                            strm_content = f.read().strip()
                            if strm_content.startswith("http"):
                                resolved_url = strm_content
                    except Exception as e:
                        print(f"⚠️ Erro ao ler .strm físico: {e}")

                media = vlc_instance.media_new(resolved_url)
                player.set_media(media)
                player.play()
                
                # Aguardar brevemente o player abrir o fluxo e sincronizar na posição inicial
                time.sleep(0.5)
                player.set_time(int(elapsed_seconds * 1000))
                current_video_url = video_url

        # 2. Se o player estiver ativo (não seja emergência simulada)
        if current_video_url and current_video_url != "emergency_active":
            vlc_state = player.get_state()
            
            if is_server_playing:
                if vlc_state in [vlc.State.Paused, vlc.State.Stopped]:
                    player.play()
            else:
                if vlc_state == vlc.State.Playing:
                    player.pause()

            # Sincronização de playhead
            if vlc_state == vlc.State.Playing:
                local_time_ms = player.get_time()
                server_time_ms = elapsed_seconds * 1000
                diff_ms = abs(local_time_ms - server_time_ms)
                
                # Se a diferença for de mais de 5 segundos, força o pulo de frame/seek
                if diff_ms > 5000 and local_time_ms > 0:
                    player.set_time(int(server_time_ms))
                
                now_sec = time.time()
                if now_sec - last_api_print_time >= 2:
                    sys.stdout.write(
                        f"\r📺 [NO AR] {format_time(int(local_time_ms/1000))} / {format_time(active_video_info['duration'])} | Sincronia (folga de 5s)  "
                    )
                    sys.stdout.flush()
                    last_api_print_time = now_sec

        time.sleep(0.5)

class VlcApp(tk.Tk):
    def __init__(self, server_url):
        tk.Tk.__init__(self)
        self.title("SPLX Video Player (21:9 Ultrawide 1080p)")
        self.geometry("2560x1080")
        self.configure(bg='black')

        self.video_frame = tk.Frame(self, bg='black')
        self.video_frame.pack(fill=tk.BOTH, expand=1)

        self.vlc_instance = vlc.Instance("--no-video-title-show", "--quiet", "--aspect-ratio=21:9")
        self.player = self.vlc_instance.media_player_new()

        self.bind('<Double-1>', self.toggle_fullscreen)
        self.bind('<Escape>', self.exit_fullscreen)
        self.is_fullscreen = False

        # Set VLC window to frame
        self._set_vlc_window()

        self.playout_thread = threading.Thread(target=playout_loop, args=(server_url, self.player, self.vlc_instance))
        self.playout_thread.daemon = True
        self.playout_thread.start()

    def _set_vlc_window(self):
        wid = self.video_frame.winfo_id()
        sys_os = platform.system()
        if sys_os == "Windows":
            self.player.set_hwnd(wid)
        elif sys_os == "Darwin": # Mac
            self.player.set_nsobject(wid)
        else: # Linux
            self.player.set_xwindow(wid)

    def toggle_fullscreen(self, event=None):
        self.is_fullscreen = not self.is_fullscreen
        self.attributes("-fullscreen", self.is_fullscreen)
        return "break"

    def exit_fullscreen(self, event=None):
        self.is_fullscreen = False
        self.attributes("-fullscreen", False)
        return "break"

def main():
    server_url = load_or_create_config()
    print("\n" + "═"*70)
    print(" 📺  INICIANDO SPLX PLAYOUT - PLAYER NATIVO LibVLC (Python Tkinter)")
    print("═"*70)
    
    app = VlcApp(server_url)
    app.mainloop()

if __name__ == "__main__":
    main()
