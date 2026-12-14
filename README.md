# Cameras View

Extensão do GNOME Shell (46) que mostra as câmeras da casa no painel superior.
Um clique no ícone abre miniaturas **ao vivo** de cada câmera; clicar numa miniatura abre a transmissão em janela, **sem áudio por padrão**.

## Requisitos

- GNOME Shell 46 (testado no Zorin OS, X11)
- `ffmpeg` e `ffplay` (`sudo apt install ffmpeg`)
- Câmeras com stream RTSP (testado com Intelbras/Dahua)

## Instalação

```bash
git clone git@github.com:rauye/gnome-cameras-view.git
ln -s "$PWD/gnome-cameras-view" ~/.local/share/gnome-shell/extensions/cameras-view@rauye
```

Reinicie o Shell (`Alt+F2`, `r`, Enter no X11; no Wayland, saia e entre na sessão) e ative:

```bash
gnome-extensions enable cameras-view@rauye
```

## Configuração

Na primeira execução é criado `~/.config/cameras-view/cameras.json`. Veja `cameras.example.json`:

```json
{
  "cameras": [
    {
      "name": "Portão",
      "url": "rtsp://usuario:senha@192.168.1.5:554/cam/realmonitor?channel=1&subtype=0",
      "thumb_url": "rtsp://usuario:senha@192.168.1.5:554/cam/realmonitor?channel=1&subtype=1"
    }
  ]
}
```

- `url`: stream usado na janela ao vivo.
- `thumb_url` (opcional): stream leve para as miniaturas; sem ele usa `url`.
- `audio` (opcional): `true` para abrir com som.

O arquivo contém senhas; mantenha-o com permissão `600` e **nunca o publique**.

## Ajustes

No início de `extension.js`: `THUMB_W`/`THUMB_H` (tamanho, 4:3), `COLUMNS` e `STREAM_FPS`.
