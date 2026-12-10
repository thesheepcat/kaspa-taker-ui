# KaspaSwap Taker UI

## ⚠️ Important Disclaimer

**This is an educational experiment and Proof of Concept (PoC) only!**

This application demonstrates how atomic swaps between Bitcoin Lightning Network and Kaspa work in practice. It's designed purely for educational purposes and experimentation.

### 🚨 Critical Warnings

- **MAINNET USAGE**: This application operates on Bitcoin and Kaspa mainnets with real funds
- **EDUCATIONAL ONLY**: Use only minimal amounts for learning purposes
- **NOT FOR PRODUCTION**: This is experimental software - use at your own risk
- **INDEPENDENT PROJECT**: This is not part of the LordStapy project, but rather a free community initiative to experiment with the atomic swap platform he's building

## 📋 Prerequisites

- Node.js 22.12+ and npm
- Tor daemon running on `127.0.0.1:9050` (makers are reached only through Tor)
- Small amounts of Bitcoin LN and KAS for testing

## 🚀 Getting Started

```bash
git clone https://github.com/thesheepcat/kaspa-taker-ui.git
cd kaspa-taker-ui
npm install
```

### Run in debug mode

```bash
npm run dev
```

Starts Vite with hot reload and opens the Electron window (DevTools available).

### Build for release

```bash
npm run electron:linux   # Linux x64 → release/
npm run electron:win     # Windows x64 → release/
```

Every push to `master` runs the checks and then publishes a GitHub release `v<version>` (Linux AppImage and deb, Windows installer and portable), with `version` taken from `package.json`. Bump it to publish a new release; an already released version is skipped.

---

**Remember: Only use small amounts for educational testing. This is experimental software running on mainnet!**
