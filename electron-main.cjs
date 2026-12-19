const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

let mainWindow;
let serverProcess;
let vlcProcess;

function startVlcPlayer() {
  console.log('[Electron] Iniciando VLC Player...');
  
  const vlcPath = path.join(__dirname, 'vlc_player.py');
  
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
  
  vlcProcess = spawn(pythonCmd, [vlcPath], {
    cwd: __dirname,
    env: { ...process.env },
    windowsHide: true
  });

  vlcProcess.stdout.on('data', (data) => {
    console.log(`[VLC] ${data}`);
  });

  vlcProcess.stderr.on('data', (data) => {
    console.error(`[VLC Error] ${data}`);
  });
}
const PORT = 3000;
const SERVER_URL = `http://localhost:${PORT}`;

function startExpressServer() {
  console.log('[Electron] Iniciando servidor do Playout...');
  
  // No ambiente empacotado, podemos usar a versão compilada dist/server.cjs,
  // ou npx tsx no ambiente de desenvolvimento.
  const isProd = app.isPackaged;
  const serverPath = isProd 
    ? path.join(__dirname, 'dist', 'server.cjs') 
    : path.join(__dirname, 'server.ts');

  const userDataPath = app.getPath('userData');

  if (isProd) {
    serverProcess = spawn('node', [serverPath], {
      cwd: __dirname,
      env: { ...process.env, NODE_ENV: 'production', USER_DATA_PATH: userDataPath },
      windowsHide: true
    });
  } else {
    // Desenvolvimento
    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    serverProcess = spawn(cmd, ['tsx', serverPath], {
      cwd: __dirname,
      env: { ...process.env, NODE_ENV: 'development', USER_DATA_PATH: userDataPath },
      shell: true,
      windowsHide: true
    });
  }

  serverProcess.stdout.on('data', (data) => {
    console.log(`[Playout Server] ${data}`);
  });

  serverProcess.stderr.on('data', (data) => {
    console.error(`[Playout Server Error] ${data}`);
  });
}

function checkServerReady(callback) {
  const req = http.get(`${SERVER_URL}/api/health`, (res) => {
    if (res.statusCode === 200) {
      callback();
    } else {
      setTimeout(() => checkServerReady(callback), 500);
    }
  });

  req.on('error', () => {
    setTimeout(() => checkServerReady(callback), 500);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    title: 'Playout Pro - Aplicativo Windows',
    backgroundColor: '#050505',
    icon: path.join(__dirname, 'assets', 'icon.ico'), // Opcional se houver um ícone
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // Remove o menu de navegador padrão para parecer um app nativo limpo
  mainWindow.setMenuBarVisibility(false);

  // Load a simple loading screen
  mainWindow.loadURL(`data:text/html;charset=utf-8,
    <html>
      <body style="background-color: %23050505; color: white; display: flex; flex-direction: column; justify-content: center; align-items: center; height: 100vh; margin: 0; font-family: sans-serif;">
        <h1 style="font-size: 2rem; margin-bottom: 1rem;">Splx Playout</h1>
        <p style="color: %23888;">Inicializando servidor local e recursos...</p>
        <div style="margin-top: 2rem; width: 40px; height: 40px; border: 4px solid %23333; border-top-color: %23fff; border-radius: 50%; animation: spin 1s linear infinite;"></div>
        <style>@keyframes spin { to { transform: rotate(360deg); } }</style>
      </body>
    </html>
  `);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('ready', () => {
  createWindow();
  startExpressServer();
  startVlcPlayer();
  
  checkServerReady(() => {
    console.log('[Electron] Servidor pronto! Carregando interface...');
    if (mainWindow) {
      mainWindow.loadURL(SERVER_URL);
    }
  });
});

app.on('window-all-closed', () => {
  console.log('[Electron] Fechando aplicativo e encerrando servidor background...');
  if (serverProcess) {
    serverProcess.kill('SIGINT');
  }
  if (vlcProcess) {
    vlcProcess.kill('SIGINT');
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
