import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const THUMB_W = 400;
const THUMB_H = 300;
const COLUMNS = 2;
const STREAM_FPS = 5;

const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'cameras-view']);
const CONFIG_FILE = GLib.build_filenamev([CONFIG_DIR, 'cameras.json']);
const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'cameras-view']);

const EXAMPLE_CONFIG = {
    cameras: [
        {name: 'Sala', url: 'rtsp://usuario:senha@192.168.0.10:554/stream1'},
        {name: 'Garagem', url: 'rtsp://usuario:senha@192.168.0.11:554/stream1', audio: false},
    ],
};

function loadCameras() {
    try {
        if (!GLib.file_test(CONFIG_FILE, GLib.FileTest.EXISTS)) {
            GLib.mkdir_with_parents(CONFIG_DIR, 0o700);
            const f = Gio.File.new_for_path(CONFIG_FILE);
            f.replace_contents(JSON.stringify(EXAMPLE_CONFIG, null, 2), null, false,
                Gio.FileCreateFlags.PRIVATE, null);
        }
        const [, bytes] = GLib.file_get_contents(CONFIG_FILE);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        return Array.isArray(data.cameras) ? data.cameras : [];
    } catch (e) {
        console.error(`[cameras-view] erro lendo config: ${e}`);
        return null;
    }
}

export default class CamerasViewExtension extends Extension {
    enable() {
        GLib.mkdir_with_parents(CACHE_DIR, 0o700);
        this._players = new Map();
        this._generation = 0;
        this._streams = [];
        this._button = new PanelMenu.Button(0.0, 'Cameras View', false);
        this._button.add_child(new St.Icon({
            icon_name: 'camera-video-symbolic',
            style_class: 'system-status-icon',
            style: 'padding: 0 6px; margin: 0;',
        }));
        // Espaçamento lateral reduzido (~6px de cada lado), igual ao downloads-stack;
        // o tema Zorin soma ~23px (hpadding do botão + borda + padding/margin do ícone).
        this._button.set_style('-natural-hpadding: 0px; -minimum-hpadding: 0px; border-left-width: 0; border-right-width: 0;');
        this._menuSection = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._button.menu.addMenuItem(this._menuSection);
        this._button.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._rebuild();
            else {
                this._generation++;
                this._stopStreams();
            }
        });
        Main.panel.addToStatusArea(this.uuid, this._button);
    }

    disable() {
        this._generation++;
        this._stopStreams();
        for (const p of this._players.values())
            p.force_exit();
        this._players = null;
        this._button?.destroy();
        this._button = null;
    }

    _rebuild() {
        const gen = ++this._generation;
        this._stopStreams();
        this._menuSection.actor.remove_all_children();
        const box = new St.BoxLayout({vertical: true, style: 'spacing: 10px; padding: 6px;'});
        this._menuSection.actor.add_child(box);

        const cameras = loadCameras();
        if (cameras === null || cameras.length === 0) {
            box.add_child(new St.Label({
                text: cameras === null
                    ? `Erro no arquivo de configuração:\n${CONFIG_FILE}`
                    : `Nenhuma câmera configurada:\n${CONFIG_FILE}`,
            }));
            return;
        }

        let row = null;
        cameras.forEach((cam, i) => {
            if (i % COLUMNS === 0) {
                row = new St.BoxLayout({style: 'spacing: 10px;'});
                box.add_child(row);
            }
            row.add_child(this._buildTile(cam, gen));
        });

        const actions = new St.BoxLayout({style: 'spacing: 10px;'});
        const all = this._smallButton('Abrir todas', () => {
            cameras.forEach(c => this._openLive(c));
            this._button.menu.close();
        });
        const edit = this._smallButton('Editar câmeras', () => {
            Gio.AppInfo.launch_default_for_uri(`file://${CONFIG_FILE}`, null);
            this._button.menu.close();
        });
        actions.add_child(all);
        actions.add_child(edit);
        box.add_child(actions);
    }

    _smallButton(label, cb) {
        const b = new St.Button({label, style_class: 'button', can_focus: true, x_expand: true});
        b.connect('clicked', cb);
        return b;
    }

    _buildTile(cam, gen) {
        const thumb = new St.Bin({
            width: THUMB_W, height: THUMB_H,
            style: 'background-color: #222; border-radius: 6px;',
            child: new St.Label({text: 'Carregando…', y_align: Clutter.ActorAlign.CENTER,
                x_align: Clutter.ActorAlign.CENTER, style: 'color: #aaa;'}),
        });
        const label = new St.Label({text: cam.name ?? 'Câmera', x_align: Clutter.ActorAlign.CENTER});
        const content = new St.BoxLayout({vertical: true, style: 'spacing: 4px;'});
        content.add_child(thumb);
        content.add_child(label);
        const tile = new St.Button({child: content, can_focus: true, reactive: true,
            style: 'padding: 4px; border-radius: 8px;'});
        tile.connect('clicked', () => {
            this._openLive(cam);
            this._button.menu.close();
        });
        this._fetchThumb(cam, thumb, gen);
        return tile;
    }

    _stopStreams() {
        for (const p of this._streams ?? [])
            p.force_exit();
        this._streams = [];
    }

    // Miniatura "ao vivo": um ffmpeg por câmera gera MJPEG (poucos fps) pelo stdout.
    _fetchThumb(cam, thumb, gen) {
        const src = cam.thumb_url ?? cam.url;
        const args = ['ffmpeg', '-loglevel', 'error', '-nostdin'];
        if (src.startsWith('rtsp'))
            args.push('-rtsp_transport', 'tcp');
        args.push('-i', src, '-an', '-vf', `fps=${STREAM_FPS},scale=${THUMB_W * 2}:-2`,
            '-q:v', '7', '-f', 'image2pipe', '-c:v', 'mjpeg', '-');
        let proc;
        try {
            proc = Gio.Subprocess.new(args,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.error(`[cameras-view] ffmpeg: ${e}`);
            return;
        }
        this._streams.push(proc);

        const view = new Clutter.Actor({width: THUMB_W, height: THUMB_H,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT});
        let gotFrame = false;
        let buf = new Uint8Array(0);
        const stream = proc.get_stdout_pipe();

        const showFrame = jpeg => {
            try {
                const loader = new GdkPixbuf.PixbufLoader();
                loader.write(jpeg);
                loader.close();
                const pb = loader.get_pixbuf();
                const img = new Clutter.Image();
                img.set_data(pb.get_pixels(),
                    pb.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                    pb.get_width(), pb.get_height(), pb.get_rowstride());
                view.set_content(img);
                if (!gotFrame) {
                    gotFrame = true;
                    thumb.set_child(view);
                }
            } catch (_e) { /* quadro corrompido: ignora */ }
        };

        const readMore = () => {
            stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, null, (s, res) => {
                if (gen !== this._generation || !this._button)
                    return;
                let bytes;
                try { bytes = s.read_bytes_finish(res); } catch (_e) { bytes = null; }
                if (!bytes || bytes.get_size() === 0) {
                    if (!gotFrame)
                        thumb.set_child(new St.Label({text: 'Sem sinal', style: 'color: #e88;',
                            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
                    return;
                }
                const chunk = bytes.toArray();
                const merged = new Uint8Array(buf.length + chunk.length);
                merged.set(buf);
                merged.set(chunk, buf.length);
                buf = merged;
                // extrai todos os JPEGs completos (FFD8 ... FFD9); exibe o mais recente
                let last = null;
                for (;;) {
                    let end = -1;
                    for (let i = 2; i < buf.length - 1; i++) {
                        if (buf[i] === 0xFF && buf[i + 1] === 0xD9) { end = i + 2; break; }
                    }
                    if (end < 0)
                        break;
                    last = buf.slice(0, end);
                    buf = buf.slice(end);
                }
                if (last)
                    showFrame(last);
                readMore();
            });
        };
        readMore();
    }

    _openLive(cam) {
        const key = cam.url;
        if (this._players.has(key))
            return; // já aberta
        const args = ['ffplay', '-window_title', cam.name ?? 'Câmera', '-fflags', 'nobuffer',
            '-flags', 'low_delay', '-loglevel', 'quiet'];
        if (cam.audio !== true)
            args.push('-an'); // sem áudio por padrão
        if (cam.url.startsWith('rtsp'))
            args.push('-rtsp_transport', 'tcp');
        args.push(cam.url);
        try {
            const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
            this._players.set(key, proc);
            proc.wait_async(null, () => this._players?.delete(key));
        } catch (e) {
            Main.notifyError('Cameras View', `Não foi possível abrir ${cam.name}: ${e.message}`);
        }
    }
}
