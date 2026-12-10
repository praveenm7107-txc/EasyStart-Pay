import { expect } from 'chai';
import { network } from 'hardhat';
const { ethers, networkHelpers } = await network.connect();
const ref = (payer: string, label: string) => `${payer.toLowerCase()}${ethers.id(label).slice(2, 26)}`;

describe('EscrowManager', function () {
  async function setup() {
    const [admin, buyer, seller, arbitrator, attacker] = await ethers.getSigners();
    const escrow = await ethers.deployContract('EscrowManager', [admin.address, arbitrator.address]);
    const token = await ethers.deployContract('PaymentToken', [buyer.address, 10000]);
    const expiry = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600;
    return { admin, buyer, seller, arbitrator, attacker, escrow, token, expiry };
  }
  it('funds and releases only with buyer consent', async function () {
    const { buyer, seller, attacker, escrow, expiry } = await setup(); const id = ref(buyer.address, 'escrow-release');
    await escrow.connect(buyer).createEscrow(id, seller.address, ethers.ZeroAddress, 1000, expiry);
    await expect(escrow.connect(attacker).fundEscrow(id, { value: 1000 })).to.be.revertedWithCustomError(escrow, 'Unauthorized');
    await escrow.connect(buyer).fundEscrow(id, { value: 1000 });
    await expect(escrow.connect(attacker).confirmDelivery(id)).to.be.revertedWithCustomError(escrow, 'Unauthorized');
    const before = await ethers.provider.getBalance(seller.address); await escrow.connect(buyer).confirmDelivery(id);
    expect(await ethers.provider.getBalance(seller.address)).to.equal(before + 1000n);
    expect((await escrow.escrows(id)).state).to.equal(5n);
    await expect(escrow.connect(buyer).confirmDelivery(id)).to.be.revertedWithCustomError(escrow, 'InvalidState');
  });
  it('allows seller-approved refunds and prevents anyone else from redirecting funds', async function () {
    const { buyer, seller, attacker, escrow, token, expiry } = await setup(); const id = ref(buyer.address, 'escrow-refund');
    await escrow.setTokenApproval(await token.getAddress(), true);
    await escrow.connect(buyer).createEscrow(id, seller.address, await token.getAddress(), 500, expiry);
    await token.connect(buyer).approve(await escrow.getAddress(), 500); await escrow.connect(buyer).fundEscrow(id);
    await escrow.connect(buyer).requestRefund(id);
    await expect(escrow.connect(attacker).acceptRefund(id)).to.be.revertedWithCustomError(escrow, 'Unauthorized');
    await escrow.connect(seller).acceptRefund(id); expect(await token.balanceOf(buyer.address)).to.equal(10000n);
  });
  it('allows expiry refunds while paused, so an admin cannot freeze exits', async function () {
    const { buyer, seller, escrow, expiry } = await setup(); const id = ref(buyer.address, 'expiry');
    await escrow.connect(buyer).createEscrow(id, seller.address, ethers.ZeroAddress, 1000, expiry); await escrow.connect(buyer).fundEscrow(id, { value: 1000 });
    await expect(escrow.connect(buyer).refundExpired(id)).to.be.revertedWithCustomError(escrow, 'InvalidExpiry');
    await escrow.pause(); await networkHelpers.time.increaseTo(expiry);
    await escrow.connect(buyer).refundExpired(id); expect((await escrow.escrows(id)).state).to.equal(6n);
  });
  it('limits dispute resolution to an arbitrator and original parties', async function () {
    const { buyer, seller, arbitrator, attacker, escrow, expiry } = await setup(); const id = ref(buyer.address, 'dispute');
    await escrow.connect(buyer).createEscrow(id, seller.address, ethers.ZeroAddress, 1001, expiry); await escrow.connect(buyer).fundEscrow(id, { value: 1001 }); await escrow.connect(seller).dispute(id);
    await expect(escrow.connect(attacker).resolveDispute(id, 5000)).to.be.revert(ethers);
    const buyerBefore = await ethers.provider.getBalance(buyer.address), sellerBefore = await ethers.provider.getBalance(seller.address);
    await escrow.connect(arbitrator).resolveDispute(id, 5000);
    expect(await ethers.provider.getBalance(buyer.address)).to.equal(buyerBefore + 500n); expect(await ethers.provider.getBalance(seller.address)).to.equal(sellerBefore + 501n);
    expect(await ethers.provider.getBalance(attacker.address)).to.be.greaterThan(0n); expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(0n);
  });
});

describe('PaymentSplitter', function () {
  async function setup() { const [payer, a, b] = await ethers.getSigners(); const splitter = await ethers.deployContract('PaymentSplitter', [payer.address]); const token = await ethers.deployContract('PaymentToken', [payer.address, 10000]); return { payer, a, b, splitter, token }; }
  it('credits valid shares and assigns rounding remainder without losing funds', async function () {
    const { payer, a, b, splitter } = await setup(); const id = ref(payer.address, 'split-native');
    await splitter.connect(payer).splitNative(id, [a.address, b.address], [3333, 6667], { value: 101 });
    expect(await splitter.credits(ethers.ZeroAddress, a.address)).to.equal(33n); expect(await splitter.credits(ethers.ZeroAddress, b.address)).to.equal(68n);
    await splitter.connect(a).withdraw(ethers.ZeroAddress); expect(await splitter.credits(ethers.ZeroAddress, a.address)).to.equal(0n);
    await expect(splitter.connect(payer).splitNative(id, [a.address, b.address], [3333, 6667], { value: 101 })).to.be.revertedWithCustomError(splitter, 'DuplicateReference');
  });
  it('rejects invalid shares and duplicate recipients', async function () {
    const { payer, a, b, splitter } = await setup();
    await expect(splitter.splitNative(ref(payer.address, 'bad-shares'), [a.address, b.address], [5000, 4999], { value: 1 })).to.be.revertedWithCustomError(splitter, 'InvalidShares');
    await expect(splitter.splitNative(ref(payer.address, 'duplicates'), [a.address, a.address], [5000, 5000], { value: 1 })).to.be.revertedWithCustomError(splitter, 'InvalidRecipients');
  });
  it('supports ERC-20 deposits and independent withdrawals', async function () {
    const { payer, a, b, splitter, token } = await setup(); const tokenAddress = await token.getAddress();
    await splitter.setTokenApproval(tokenAddress, true); await token.connect(payer).approve(await splitter.getAddress(), 1000); await splitter.connect(payer).splitToken(ref(payer.address, 'split-token'), tokenAddress, 1000, [a.address, b.address], [7000, 3000]);
    await splitter.connect(b).withdraw(tokenAddress); expect(await token.balanceOf(b.address)).to.equal(300n); expect(await splitter.credits(tokenAddress, a.address)).to.equal(700n);
  });
});

describe('RefundManager', function () {
  async function setup() {
    const [admin, buyer, merchant, attacker] = await ethers.getSigners(); const processor = await ethers.deployContract('PaymentProcessor', [admin.address]); const refunds = await ethers.deployContract('RefundManager', [await processor.getAddress()]);
    const deadline = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600; const reference = ref(buyer.address, 'original');
    await processor.connect(buyer).payNative(merchant.address, reference, deadline, { value: 1000 }); return { admin, buyer, merchant, attacker, processor, refunds, reference };
  }
  it('requires the original buyer and merchant to request, authorize and fund a refund', async function () {
    const { buyer, merchant, attacker, refunds, reference } = await setup();
    await expect(refunds.connect(attacker).requestRefund(reference, 500)).to.be.revertedWithCustomError(refunds, 'Unauthorized');
    await refunds.connect(buyer).requestRefund(reference, 500);
    await expect(refunds.connect(attacker).authorizeRefund(1)).to.be.revertedWithCustomError(refunds, 'Unauthorized');
    await refunds.connect(merchant).authorizeRefund(1); await expect(refunds.connect(merchant).executeRefund(1, { value: 499 })).to.be.revertedWithCustomError(refunds, 'InvalidAmount');
    const before = await ethers.provider.getBalance(buyer.address); await refunds.connect(merchant).executeRefund(1, { value: 500 }); expect(await ethers.provider.getBalance(buyer.address)).to.equal(before + 500n);
    await expect(refunds.connect(merchant).executeRefund(1, { value: 500 })).to.be.revertedWithCustomError(refunds, 'InvalidState');
  });
  it('prevents over-refunds and releases reservations when a request is rejected', async function () {
    const { buyer, merchant, refunds, reference } = await setup(); await refunds.connect(buyer).requestRefund(reference, 700);
    await expect(refunds.connect(buyer).requestRefund(reference, 301)).to.be.revertedWithCustomError(refunds, 'InvalidAmount');
    await refunds.connect(merchant).rejectRefund(1); await refunds.connect(buyer).requestRefund(reference, 1000); expect(await refunds.reservedAmount(reference)).to.equal(1000n);
  });
});

describe('MerchantRegistry', function () {
  it('keeps business references off-chain-compatible and restricts verification', async function () {
    const [admin, verifier, merchant, attacker] = await ethers.getSigners(); const registry = await ethers.deployContract('MerchantRegistry', [admin.address, verifier.address]);
    await registry.connect(merchant).register(ethers.id('opaque-business-reference'));
    await expect(registry.connect(attacker).setVerification(merchant.address, 2)).to.be.revert(ethers);
    await registry.connect(verifier).setVerification(merchant.address, 2); expect((await registry.merchants(merchant.address)).status).to.equal(2n);
    await registry.connect(merchant).updateReference(ethers.id('new-reference')); expect((await registry.merchants(merchant.address)).status).to.equal(1n);
  });
});
