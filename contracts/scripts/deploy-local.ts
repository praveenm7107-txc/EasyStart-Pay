import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { network } from 'hardhat';

const localUrl = process.env.LOCAL_RPC_URL || 'http://127.0.0.1:8545';
const parsedUrl = new URL(localUrl);
if (!['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname)) {
  throw new Error('deploy-local.ts only targets a local loopback Hardhat node.');
}

const { ethers } = await network.connect();
const connected = await ethers.provider.getNetwork();
if (connected.chainId !== 11155111n) {
  throw new Error(`Expected local Sepolia-compatible chainId 11155111, got ${connected.chainId}. Start Hardhat node with: npm run chain:local`);
}

const [deployer] = await ethers.getSigners();
if (!deployer) throw new Error('Local Hardhat node returned no signers.');

const processor = await ethers.deployContract('PaymentProcessor', [deployer.address]);
await processor.waitForDeployment();
const escrow = await ethers.deployContract('EscrowManager', [deployer.address, deployer.address]);
await escrow.waitForDeployment();
const splitter = await ethers.deployContract('PaymentSplitter', [deployer.address]);
await splitter.waitForDeployment();
const processorAddress = await processor.getAddress();
const refunds = await ethers.deployContract('RefundManager', [processorAddress]);
await refunds.waitForDeployment();
const merchants = await ethers.deployContract('MerchantRegistry', [deployer.address, deployer.address]);
await merchants.waitForDeployment();
const token = await ethers.deployContract('PaymentToken', [deployer.address, ethers.parseUnits('1000000', 18)]);
await token.waitForDeployment();

const runtimeCode = await ethers.provider.getCode(processorAddress);
if (runtimeCode === '0x') throw new Error('No runtime bytecode found at deployed PaymentProcessor address.');
const processorRuntimeCodeHash = ethers.keccak256(runtimeCode);

const rootEnvPath = resolve(fileURLToPath(new URL('../..', import.meta.url)), '.env');
if (existsSync(rootEnvPath)) {
  const updates: Record<string, string> = {
    LOCAL_FAUCET_URL: localUrl,
    LOCAL_PAYMENT_PROCESSOR: processorAddress,
    LOCAL_PROCESSOR_RUNTIME_CODE_HASH: processorRuntimeCodeHash,
    SEPOLIA_CONFIRMATIONS: '1',
    ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS: 'true',
    ENABLE_LOCAL_FAUCET: 'true',
    LOCAL_FAUCET_AMOUNT_ETH: '20',
  };
  let content = readFileSync(rootEnvPath, 'utf8');
  for (const [key, value] of Object.entries(updates)) {
    const lineRegex = new RegExp(`^${key}=.*$`, 'm');
    if (lineRegex.test(content)) content = content.replace(lineRegex, `${key}=${value}`);
    else content = `${content.trimEnd()}\n${key}=${value}\n`;
  }
  writeFileSync(rootEnvPath, content, 'utf8');
}

console.log(JSON.stringify({
  chainId: Number(connected.chainId),
  rpcUrl: localUrl,
  deployer: deployer.address,
  contracts: {
    processor: processorAddress,
    escrow: await escrow.getAddress(),
    splitter: await splitter.getAddress(),
    refunds: await refunds.getAddress(),
    merchants: await merchants.getAddress(),
    testToken: await token.getAddress(),
  },
  processorRuntimeCodeHash,
  envUpdated: existsSync(rootEnvPath),
}, null, 2));
