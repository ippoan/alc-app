# Nuxt Minimal Starter

Look at the [Nuxt documentation](https://nuxt.com/docs/getting-started/introduction) to learn more.

## Setup

Make sure to install dependencies:

```bash
# npm
npm install

# pnpm
pnpm install

# yarn
yarn install

# bun
bun install
```

## Development Server

Start the development server on `http://localhost:3000`:

```bash
# npm
npm run dev

# pnpm
pnpm dev

# yarn
yarn dev

# bun
bun run dev
```

## Production

Build the application for production:

```bash
# npm
npm run build

# pnpm
pnpm build

# yarn
yarn build

# bun
bun run build
```

Locally preview production build:

```bash
# npm
npm run preview

# pnpm
pnpm preview

# yarn
yarn preview

# bun
bun run preview
```

Check out the [deployment documentation](https://nuxt.com/docs/getting-started/deployment) for more information.

## 音声 (クレジット表記)

顔認証の案内音声「目を閉じてください」「目を開けてください」(`public/sounds/eye_close.wav`・`eye_open.wav`、24kHz mono s16le) は
**VOICEVOX:四国めたん** (https://voicevox.hiroshiba.jp/) で生成した合成音声を使用している。Vein Station の案内音声と同じ
ノーマル・話速 0.9 で、作り方も同じ: VOICEVOX ENGINE (`voicevox/voicevox_engine:cpu-latest`) の `/audio_query?speaker=2`
(四国めたん ノーマル) で `speedScale=0.9`・`outputSamplingRate=24000`・`outputStereo=false` を指定して `/synthesis` し、
前後の |s| <= 64 を無音として切り、ピークを 95% (31130) にそろえる (それ以外の加工はしない)。
VOICEVOX の利用規約によりクレジット表記が必要 — 本製品を紹介する資料や配布物にも「VOICEVOX:四国めたん」を記載すること。
