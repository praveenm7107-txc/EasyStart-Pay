import { network } from 'hardhat';
import { getAddress, ZeroAddress } from 'ethers';

// Explicit opt-in and supplied operators are required. This script never runs during build/test.
if (process.env.ALLOW_UNAUDITED_TESTNET_DEPLOYMENT !== 'I_ACKNOWLEDGE_TESTNET_ONLY') {
  throw new Error('Deployment disabled. Review SECURITY.md and explicitly acknowledge testnet-only deployment.');
}
function requiredAddress(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; no deployment roles are guessed.`);
  let address: string;
  try { address = getAddress(value); } catch { throw new Error(`${name} must be a valid EVM address.`); }
  if (address === ZeroAddress) throw new Error(`${name} cannot be the zero address.`);
  return address;
}
const admin = requiredAddress('DEPLOY_ADMIN_ADDRESS');
const arbitrator = requiredAddress('DEPLOY_ARBITRATOR_ADDRESS');
const verifier = requiredAddress('DEPLOY_VERIFIER_ADDRESS');
// Validate optional token settings before any paid deployment transaction is sent.
const deployToken = process.env.DEPLOY_TEST_TOKEN === 'true';
const tokenRecipient = deployToken ? requiredAddress('DEPLOY_TOKEN_RECIPIENT') : '';
const supplyText = process.env.DEPLOY_TOKEN_SUPPLY_BASE_UNITS ?? '';
if (deployToken && (!/^[1-9]\d{0,77}$/.test(supplyText) || BigInt(supplyText) > (2n ** 256n - 1n))) throw new Error('DEPLOY_TOKEN_SUPPLY_BASE_UNITS must be a positive uint256 integer.');
const { ethers } = await network.connect();
const connected = await ethers.provider.getNetwork();
if (connected.chainId !== 11155111n) throw new Error('This script supports Sepolia only; refusing another network.');
const [deployer] = await ethers.getSigners();
if (!deployer) throw new Error('An authorized, funded testnet deployer must be supplied securely.');

const processor = await ethers.deployContract('PaymentProcessor', [admin]); await processor.waitForDeployment();
const escrow = await ethers.deployContract('EscrowManager', [admin, arbitrator]); await escrow.waitForDeployment();
const splitter = await ethers.deployContract('PaymentSplitter', [admin]); await splitter.waitForDeployment();
const refunds = await ethers.deployContract('RefundManager', [await processor.getAddress()]); await refunds.waitForDeployment();
const merchants = await ethers.deployContract('MerchantRegistry', [admin, verifier]); await merchants.waitForDeployment();
const deployed: Record<string, { address: string; deploymentTransaction: string | null }> = {};
for (const [name, contract] of Object.entries({ processor, escrow, splitter, refunds, merchants })) {
  deployed[name] = { address: await contract.getAddress(), deploymentTransaction: contract.deploymentTransaction()?.hash ?? null };
}
if (deployToken) {
  const token = await ethers.deployContract('PaymentToken', [tokenRecipient, BigInt(supplyText)]); await token.waitForDeployment();
  deployed.testToken = { address: await token.getAddress(), deploymentTransaction: token.deploymentTransaction()?.hash ?? null };
}
const processorAddress = await processor.getAddress();
const runtimeCode = await ethers.provider.getCode(processorAddress);
if (runtimeCode === '0x') throw new Error('No runtime bytecode found at deployed processor address.');
const processorRuntimeCodeHash = ethers.keccak256(runtimeCode);
// Public deployment metadata only; no private keys are written to disk or printed.
console.log(JSON.stringify({
  chainId: Number(connected.chainId),
  deployer: deployer.address,
  contracts: deployed,
  processorRuntimeCodeHash,
  envSnippet: {
    SEPOLIA_PAYMENT_PROCESSOR: processorAddress,
    SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH: processorRuntimeCodeHash,
    ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS: 'true',
  },
  note: 'Testnet deployment only. Independently verify bytecode and audit contracts before use.',
}, null, 2));
