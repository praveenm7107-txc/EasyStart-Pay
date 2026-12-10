import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { configVariable, defineConfig } from 'hardhat/config';

loadDotenv({ path: fileURLToPath(new URL('../.env', import.meta.url)) });
import hardhatEthers from '@nomicfoundation/hardhat-ethers';
import hardhatMocha from '@nomicfoundation/hardhat-mocha';
import hardhatMatchers from '@nomicfoundation/hardhat-ethers-chai-matchers';
import hardhatNetworkHelpers from '@nomicfoundation/hardhat-network-helpers';
import hardhatVerify from '@nomicfoundation/hardhat-verify';
import hardhatTypechain from '@nomicfoundation/hardhat-typechain';

export default defineConfig({
  plugins: [hardhatEthers, hardhatMocha, hardhatMatchers, hardhatNetworkHelpers, hardhatVerify, hardhatTypechain],
  solidity: { profiles: { default: { version: '0.8.28', settings: { optimizer: { enabled: true, runs: 200 } } } } },
  networks: {
    hardhatMainnet: { type: 'edr-simulated', chainType: 'l1', chainId: 11155111 },
    localhost: { type: 'http', chainType: 'l1', url: process.env.LOCAL_RPC_URL || 'http://127.0.0.1:8545' },
    sepolia: { type: 'http', chainType: 'l1', url: configVariable('SEPOLIA_RPC_URL'), accounts: [configVariable('SEPOLIA_PRIVATE_KEY')] },
  },
});
