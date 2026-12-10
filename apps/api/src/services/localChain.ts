import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ContractFactory, JsonRpcProvider } from 'ethers';
import { SEPOLIA_CHAIN_ID } from '@easystart/shared';
import { env } from '../config/env.js';
import { hydrateAllLocalBalancesFromFirestore } from './localBalanceStore.js';
import { logger } from './logger.js';

const currentModuleUrl = typeof __filename === 'string' ? pathToFileURL(__filename).href : import.meta.url;
const rootDir = fileURLToPath(new URL('../../../..', currentModuleUrl));
let bootPromise: Promise<void> | null = null;
let childProc: ChildProcess | null = null;

function cleanupChild() {
  if (childProc && !childProc.killed) {
    try { childProc.kill(); } catch { /* process already exited */ }
    childProc = null;
  }
}

async function isRpcReachable(rpcUrl: string): Promise<boolean> {
  const provider = new JsonRpcProvider(rpcUrl, undefined, { batchMaxCount: 1 });
  try {
    const net = await Promise.race([
      provider.getNetwork(),
      new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('timeout')), 1500); }),
    ]);
    return Number(net.chainId) === SEPOLIA_CHAIN_ID;
  } catch {
    return false;
  } finally {
    provider.destroy();
  }
}

async function ensurePaymentProcessorDeployed(rpcUrl: string): Promise<void> {
  const artifactPath = resolve(rootDir, 'contracts/artifacts/contracts/PaymentProcessor.sol/PaymentProcessor.json');
  if (!existsSync(artifactPath)) return;
  const provider = new JsonRpcProvider(rpcUrl, SEPOLIA_CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
  try {
    await hydrateAllLocalBalancesFromFirestore(provider);
    if (env.localProcessor) {
      const existingCode = await provider.getCode(env.localProcessor).catch(() => '0x');
      if (existingCode !== '0x') return;
    }
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as { abi: unknown[]; bytecode: string };
    const deployer = await provider.getSigner(0);
    const deployerAddress = await deployer.getAddress();
    const factory = new ContractFactory(artifact.abi as ConstructorParameters<typeof ContractFactory>[0], artifact.bytecode, deployer);
    const contract = await factory.deploy(deployerAddress);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    logger.info({ processorAddress: address }, 'Local PaymentProcessor contract ready');
  } catch (error) {
    logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Could not auto-deploy local PaymentProcessor');
  } finally {
    provider.destroy();
  }
}

/**
 * Ensures a local Hardhat node and PaymentProcessor deployment are available in non-production
 * development mode so new users immediately receive local 20 ETH without manual chain commands.
 */
export function ensureLocalChainReady(): Promise<void> {
  if (env.nodeEnv === 'production' || !env.localTestnet || !env.localFaucetUrl) {
    return Promise.resolve();
  }
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    const rpcUrl = env.localFaucetUrl;
    if (!(await isRpcReachable(rpcUrl))) {
      const cliPath = resolve(rootDir, 'node_modules/hardhat/dist/src/cli.js');
      if (!existsSync(cliPath)) {
        logger.warn('Hardhat CLI not found; run npm run chain:local manually for local ETH');
        return;
      }
      const parsed = new URL(rpcUrl);
      const port = parsed.port || '8545';
      const hostname = parsed.hostname === '::1' ? '127.0.0.1' : parsed.hostname;
      childProc = spawn(process.execPath, [cliPath, 'node', '--chain-id', String(SEPOLIA_CHAIN_ID), '--hostname', hostname, '--port', port], {
        cwd: resolve(rootDir, 'contracts'),
        stdio: 'ignore',
        windowsHide: true,
      });
      childProc.on('error', () => { childProc = null; });
      childProc.on('exit', () => { childProc = null; });
      process.once('exit', cleanupChild);
      process.once('SIGINT', cleanupChild);
      process.once('SIGTERM', cleanupChild);

      const deadline = Date.now() + 20_000;
      let up = false;
      while (Date.now() < deadline) {
        if (await isRpcReachable(rpcUrl)) {
          up = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      if (!up) {
        logger.warn({ rpcUrl }, 'Timed out waiting for automatic local Hardhat chain');
        return;
      }
      logger.info({ rpcUrl }, 'Started local Hardhat chain automatically');
    }
    await ensurePaymentProcessorDeployed(rpcUrl);
  })();

  return bootPromise;
}

export async function waitForLocalChainReady(): Promise<void> {
  if (!bootPromise) return;
  await Promise.race([bootPromise, new Promise((r) => setTimeout(r, 15_000))]);
}
