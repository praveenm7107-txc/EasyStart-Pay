import { expect } from 'chai';
import { network } from 'hardhat';
const { ethers } = await network.connect();
const ref = (payer: string, label: string) => `${payer.toLowerCase()}${ethers.id(label).slice(2, 26)}`;

describe('Token safety', function () {
  it('prevents unapproved tokens and rolls back fee-on-transfer payment attempts', async function () {
    const [admin, buyer, seller, attacker] = await ethers.getSigners();
    const processor = await ethers.deployContract('PaymentProcessor', [admin.address]);
    const token = await ethers.deployContract('FeeOnTransferToken', [buyer.address]); const tokenAddress = await token.getAddress();
    const deadline = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600; const id = ref(buyer.address, 'fee-payment');
    await token.connect(buyer).approve(await processor.getAddress(), 100);
    await expect(processor.connect(attacker).setTokenApproval(tokenAddress, true)).to.be.revert(ethers);
    await expect(processor.connect(buyer).payToken(tokenAddress, seller.address, 100, id, deadline)).to.be.revertedWithCustomError(processor, 'TokenNotApproved');
    await processor.setTokenApproval(tokenAddress, true); await token.setFeeEnabled(true);
    await expect(processor.connect(buyer).payToken(tokenAddress, seller.address, 100, id, deadline)).to.be.revertedWithCustomError(processor, 'UnsupportedTokenBehavior');
    expect(await token.balanceOf(buyer.address)).to.equal(10000n); expect(await token.balanceOf(seller.address)).to.equal(0n); expect((await processor.payments(id)).sender).to.equal(ethers.ZeroAddress);
  });
  it('preserves escrow state if a once-accepted token changes its payout behavior', async function () {
    const [admin, buyer, seller, arbitrator, attacker] = await ethers.getSigners();
    const escrow = await ethers.deployContract('EscrowManager', [admin.address, arbitrator.address]); const token = await ethers.deployContract('FeeOnTransferToken', [buyer.address]);
    const address = await token.getAddress(), id = ref(buyer.address, 'fee-escrow'), expiry = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600;
    await expect(escrow.connect(attacker).setTokenApproval(address, true)).to.be.revert(ethers);
    await expect(escrow.connect(buyer).createEscrow(id, seller.address, address, 100, expiry)).to.be.revertedWithCustomError(escrow, 'TokenNotApproved');
    await escrow.setTokenApproval(address, true); await escrow.connect(buyer).createEscrow(id, seller.address, address, 100, expiry);
    await token.connect(buyer).approve(await escrow.getAddress(), 100); await escrow.connect(buyer).fundEscrow(id);
    await escrow.setTokenApproval(address, false); // removal blocks new funds, not legitimate exit attempts
    await token.setFeeEnabled(true);
    await expect(escrow.connect(buyer).confirmDelivery(id)).to.be.revertedWithCustomError(escrow, 'UnsupportedTokenBehavior');
    expect((await escrow.escrows(id)).state).to.equal(2n); expect(await token.balanceOf(await escrow.getAddress())).to.equal(100n);
    await token.setFeeEnabled(false); await escrow.connect(buyer).confirmDelivery(id); expect(await token.balanceOf(seller.address)).to.equal(100n);
  });
  it('preserves splitter credits if an approved token later takes a withdrawal fee', async function () {
    const [admin, payer, recipient, attacker] = await ethers.getSigners();
    const splitter = await ethers.deployContract('PaymentSplitter', [admin.address]); const token = await ethers.deployContract('FeeOnTransferToken', [payer.address]); const address = await token.getAddress();
    await expect(splitter.connect(attacker).setTokenApproval(address, true)).to.be.revert(ethers);
    await token.connect(payer).approve(await splitter.getAddress(), 100);
    await expect(splitter.connect(payer).splitToken(ref(payer.address, 'split-fee'), address, 100, [recipient.address], [10000])).to.be.revertedWithCustomError(splitter, 'TokenNotApproved');
    await splitter.setTokenApproval(address, true); await splitter.connect(payer).splitToken(ref(payer.address, 'split-fee'), address, 100, [recipient.address], [10000]);
    await splitter.setTokenApproval(address, false); await token.setFeeEnabled(true);
    await expect(splitter.connect(recipient).withdraw(address)).to.be.revertedWithCustomError(splitter, 'UnsupportedTokenBehavior');
    expect(await splitter.credits(address, recipient.address)).to.equal(100n);
    await token.setFeeEnabled(false); await splitter.connect(recipient).withdraw(address); expect(await token.balanceOf(recipient.address)).to.equal(100n);
  });
  it('does not mark a partial token refund executed when the buyer receives less', async function () {
    const [admin, buyer, merchant] = await ethers.getSigners();
    const processor = await ethers.deployContract('PaymentProcessor', [admin.address]); const refunds = await ethers.deployContract('RefundManager', [await processor.getAddress()]);
    const token = await ethers.deployContract('FeeOnTransferToken', [buyer.address]), address = await token.getAddress();
    const deadline = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600, original = ref(buyer.address, 'token-original');
    await processor.setTokenApproval(address, true); await token.connect(buyer).approve(await processor.getAddress(), 100);
    await processor.connect(buyer).payToken(address, merchant.address, 100, original, deadline);
    await refunds.connect(buyer).requestRefund(original, 50); await refunds.connect(merchant).authorizeRefund(1); await token.connect(merchant).approve(await refunds.getAddress(), 50);
    await token.setFeeEnabled(true); await expect(refunds.connect(merchant).executeRefund(1)).to.be.revertedWithCustomError(refunds, 'UnsupportedTokenBehavior');
    expect((await refunds.refunds(1)).state).to.equal(2n);
    await token.setFeeEnabled(false); await refunds.connect(merchant).executeRefund(1); expect((await refunds.refunds(1)).state).to.equal(3n);
  });
});
