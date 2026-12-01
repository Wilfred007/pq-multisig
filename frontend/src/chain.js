import { defineChain } from 'viem';

export const qoreTestnet = defineChain({
  id: 9800,
  name: 'QoreChain Testnet (diana)',
  nativeCurrency: { name: 'QOR', symbol: 'QOR', decimals: 18 },
  rpcUrls: { default: { http: ['https://evm-testnet.qore.host'] } },
  blockExplorers: { default: { name: 'QoreChain Explorer', url: 'https://explore.qore.network' } },
  testnet: true,
});
