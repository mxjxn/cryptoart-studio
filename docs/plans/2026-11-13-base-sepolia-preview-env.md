# Base Sepolia preview factory env (2026-11-28)

Public on-chain addresses from the redeploy after lazy/blind/burn-to-mint. **Not secrets.** Compiled with optimizer runs 200 so the ERC-721 factory fits under the EIP-170 limit.

```
CHAIN_84532_FACTORY_ADDRESS=0x71BA8D02b414fA6DBF6F2dB316067B0A11a39781
CHAIN_84532_ERC1155_FACTORY_ADDRESS=0xeD0e7E10D7F797c6A14567D6f05677e1371efbd1
CHAIN_84532_START_BLOCK=64862415
CHAIN_84532_FACTORY_START_BLOCK=64862415
CHAIN_84532_MARKETPLACE_ADDRESS=0xfd35bF63448595377d5bc2fCB435239Ba2AFB3ea
```

| | |
|--|--|
| Owner | `0x9F8679C8F662fdF09654FE73BD3702eDeeD1B9f3` |
| ERC-721 factory tx | `0x29dc6fc579c944d5a55131baa739a419bb65f688ce4358d125166c365278892e` |
| ERC-1155 factory tx | `0x80f90f2a20c49b26c6d973750cf589022bb70267d05024b5c61aab53cfc3df42` |
| Artifact | `packages/collection-contracts/deployments/base-sepolia.json` |
| Vercel project | `cryptoart-studio` → domain `cryptoart.studio` |
| Preview with these factories | `https://cryptoart-studio-eiqhi96j6-max-jacksons-projects-045a7996.vercel.app` |

The Nov 13 factories (`0xB25A…6155`, `0xAe92…aF2d`, start block `58162104`) are obsolete.

## Vercel

These vars are set on Production / Preview / Development for `cryptoart-studio`:

- `CHAIN_84532_FACTORY_ADDRESS`
- `CHAIN_84532_ERC1155_FACTORY_ADDRESS`
- `CHAIN_84532_START_BLOCK`
- `CHAIN_84532_FACTORY_START_BLOCK`
- `CHAIN_84532_MARKETPLACE_ADDRESS`
- `CHAIN_84532_RPC_URL`

### DNS (required for apex)

Domain is attached; registrar nameservers are not on Vercel yet. Either:

- **Recommended:** `A` record `cryptoart.studio` → `76.76.21.21`
- Or nameservers `ns1.vercel-dns.com` / `ns2.vercel-dns.com`

Then: `vercel domains verify cryptoart.studio`.

### Local smoke

Export the same `CHAIN_84532_*` vars in the shell that runs `apps/studio`, then open Collections → New → Base Sepolia.
