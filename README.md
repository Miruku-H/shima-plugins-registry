# Shima plugins registry · 精选插件目录

[Starter / 开发者模板](https://github.com/Miruku-H/shima-plugin-template) · [Community index / 社区索引](https://shima.miruku.tech/plugins/community-index.json)

## Propose a package · 提交审核

Open a PR adding a proposal under proposals/ with the repository URL and numeric owner/repository IDs, package subdirectory, version, supported architectures, release and asset IDs, byte length, SHA-256 and the manifest from the exact release ZIP. Include permission changes and reproducible build instructions. Only public HTTPS GitHub Releases are eligible. Never submit a private key or token.

请在 proposals/ 下通过 PR 提交以上信息。维护者复查源码、产物、权限及同版本清单。变更资产必须发新版本。社区程序仅展示来源，未经审阅不得升级为可执行包。不要在 PR 中自行更改签名或公钥。

## Maintainers · 维护者

- Review the real ZIP and match the manifest bytes. Record separate locks per architecture. Increment revoked.json sequence on every renewal, include all earlier revoked SHA-256 values and renew before expiresAt. Expiry blocks new installs and upgrades.
- Run `node verify.mjs --sign <offline-key>` locally, then `node verify.mjs` and `node --test test.mjs`. The desktop client pins the public key independently. Never sign an unreviewed checkout. 原始 JSON 和签名一起提交。私钥始终留在离线环境。
- Deploy worker.mjs and schema.mjs as ES modules. Bind Workers KV as PLUGINS, schedule `7,37 * * * *` UTC and route only `shima.miruku.tech/plugins/*`. The Worker serves text and detached signatures only. Incomplete searches and upstream failures leave the previous snapshot in place. Topic repositories need a root manifest at the release tag. 缺失摘要只提供来源信息。重传旧版会暂停分发，原记录保存在 KV。
- [GitHub Search](https://docs.github.com/en/rest/search/search) · [Release assets](https://docs.github.com/en/rest/releases/assets) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
