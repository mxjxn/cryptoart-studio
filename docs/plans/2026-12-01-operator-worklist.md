# Operator worklist — Dec 1

Companion to `2026-11-21-launch-war-room.md` §0. Every signing step is yours.
Agents never hold keys. Run from `packages/collection-contracts` unless noted.

---

## A. Verify the Sepolia factories (already deployed Nov 28, `verified: false`)

Addresses from `deployments/manifest.json`:
- 721: `0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781`
- 1155: `0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1`

Look first (click):
- https://sepolia.basescan.org/address/0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781#code
- https://sepolia.basescan.org/address/0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1#code

If "Code" tab says unverified, verify via CLI. Both factories take one
constructor arg: `initialOwner` = your `PLATFORM_OWNER_ADDRESS`. Manifest says
optimizer runs **200** (deploy-time override; foundry.toml default is 1000 —
use 200 or verification will mismatch).

```bash
export PATH="$HOME/.foundry/bin:$PATH"
export BASESCAN_API_KEY=0x...        # basescan.org account, free API key
cd packages/collection-contracts
git checkout cursor/cloud-agent-1793668111647-jftwu   # the tip, NOT main

# 721
forge verify-contract --chain-id 84532 \
  0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781 \
  src/SuchCollectionFactory.sol:SuchCollectionFactory \
  --constructor-args "$(cast abi-encode 'constructor(address)' $PLATFORM_OWNER_ADDRESS)" \
  --num-optimizer-runs 200 --etherscan-api-key "$BASESCAN_API_KEY"

# 1155
forge verify-contract --chain-id 84532 \
  0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1 \
  src/SuchCollection1155Factory.sol:SuchCollection1155Factory \
  --constructor-args "$(cast abi-encode 'constructor(address)' $PLATFORM_OWNER_ADDRESS)" \
  --num-optimizer-runs 200 --etherscan-api-key "$BASESCAN_API_KEY"
```

Foundry 1.10 note: if the final solar lint step crashes after a successful
compile, that's the known lint-engine bug — rerun with `--no-lint`; it does not
affect verification submission.

Then mark verified in the manifest:

```bash
cd ../..   # repo root
node scripts/record-factory-deployment.mjs \
  --chain-id 84532 \
  --erc721 0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781 \
  --erc1155 0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1 \
  --start-block 64862415 \
  --verified
```

Fallback if CLI verification fights you: flatten + paste on
`https://sepolia.basescan.org/verifyContract` — but try CLI first, it carries
the exact build settings.

---

## B. Broadcast + verify Base mainnet factories (the long pole)

```bash
export PLATFORM_OWNER_ADDRESS=0x...
export DEPLOYER_PRIVATE_KEY=0x...     # funded with Base ETH for deploy gas
export BASE_RPC_URL=...               # your archive RPC
export BASESCAN_API_KEY=0x...

cd packages/collection-contracts
forge script script/DeployFactory.s.sol:DeployFactory \
  --rpc-url "$BASE_RPC_URL" \
  --broadcast --verify -vvvv
```

The script prints `SuchCollectionFactory (ERC-721) deployed at:` and
`SuchCollection1155Factory (ERC-1155) deployed at:` — copy both, plus the
current block:

```bash
cast block-number --rpc-url "$BASE_RPC_URL"
```

Record:

```bash
cd ../..
node scripts/record-factory-deployment.mjs \
  --chain-id 8453 \
  --erc721 0x... --erc1155 0x... \
  --start-block <block> \
  --tx-721 0x... --tx-1155 0x... \
  --verified
```

Click-check when done:
`https://basescan.org/address/0x<factory>#code` for both.

---

## C. Same again on Ethereum mainnet

```bash
export DEPLOYER_PRIVATE_KEY=0x...     # funded with mainnet ETH
export ETH_RPC_URL=...

cd packages/collection-contracts
forge script script/DeployFactory.s.sol:DeployFactory \
  --rpc-url "$ETH_RPC_URL" \
  --broadcast --verify -vvvv

cast block-number --rpc-url "$ETH_RPC_URL"

cd ../..
node scripts/record-factory-deployment.mjs \
  --chain-id 1 \
  --erc721 0x... --erc1155 0x... \
  --start-block <block> \
  --tx-721 0x... --tx-1155 0x... \
  --verified
```

Click-check: `https://etherscan.io/address/0x<factory>#code`.

Commit the updated manifest: `git add packages/collection-contracts/deployments/manifest.json && git commit && git push` (to the tip branch).

---

## D. Studio/indexer env (Vercel dashboards — no agent can do this)

Preview first, then prod project. Full list in runbook §"Studio / indexer env"; minimum new keys:

```
CHAIN_84532_FACTORY_ADDRESS=0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781
CHAIN_84532_ERC1155_FACTORY_ADDRESS=0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1
CHAIN_84532_START_BLOCK=64862415
TURBO_PRIVATE_KEY=<your JWK>          # you generate the Arweave/Turbo wallet
X402_FACILITATOR_URL=...
CRYPTOART_MEDIA_ALLOW_MOCK_PAYMENT=false
STORAGE_POSTGRES_URL=...
# after B & C:
CHAIN_8453_* and CHAIN_1_* (factory addresses + start blocks + RPC)
CHAIN_IDS=1,8453                      # indexer project
```

Also: DNS `cryptoart.studio` → Vercel if the apex isn't resolving, and the
cryptoart **app FID** (+ custody key in host secrets) for Social compose.

---

## E. Test gates that need the env from D (I drive these with you)

- [ ] T6: media upload E2E on preview — `pnpm exec tsx scripts/e2e-media-upload.mjs` with real Turbo
- [ ] T7: indexer cron on preview — `curl -H "Authorization: Bearer $CRON_SECRET" https://<preview>/api/cron/index-events`, then check `chain_indexer_listings` populates
- [ ] T9: real-wallet mint E2E on Base Sepolia from the Studio UI (incl. the new pay-and-mint flow + network switcher)
- [ ] #213 manual gates (merge decision pending): large-file Base ETH pin, mint after chain switchback
- [ ] T10: Social compose on preview (needs app FID)
- [ ] Clean-room drill: `./scripts/clean-room-reconstruction.sh` against real Postgres
- [ ] T11: full rehearsal → then the single cutover (#198 → main)

---

## Order

A → B → C can start immediately (A is pure verification, no new deploy).
D rides alongside. E unlocks as D lands. Nothing else blocks launch.
