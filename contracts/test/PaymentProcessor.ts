import { expect } from 'chai';
import { network } from 'hardhat';
import { matchingPaymentEvent, matchesTransaction } from '../../apps/api/src/services/paymentVerification.js';

const { ethers } = await network.connect();
const ref = (payer: string, label: string) => `${payer.toLowerCase()}${ethers.id(label).slice(2, 26)}`;
describe('PaymentProcessor', function () {
  async function setup() {
    const [admin, payer, recipient, attacker] = await ethers.getSigners();
    const processor = await ethers.deployContract('PaymentProcessor', [admin.address]);
    const token = await ethers.deployContract('PaymentToken', [payer.address, ethers.parseEther('1000')]);
    const deadline = Number((await ethers.provider.getBlock('latest'))!.timestamp) + 3600;
    return { admin, payer, recipient, attacker, processor, token, deadline };
  }
  it('forwards native ETH and produces an event the API verifier accepts', async function () {
    const { payer, recipient, processor, deadline } = await setup();
    const amount = ethers.parseEther('0.1'), reference = ref(payer.address, 'native-one'), before = await ethers.provider.getBalance(recipient.address);
    const sent = await processor.connect(payer).payNative(recipient.address, reference, deadline, { value: amount });
    const receipt = await sent.wait(); const actualTx = await ethers.provider.getTransaction(sent.hash);
    expect(await ethers.provider.getBalance(recipient.address)).to.equal(before + amount);
    const expected = { sender: payer.address, recipient: recipient.address, processorAddress: await processor.getAddress(), amountBaseUnits: amount.toString(), reference, deadline };
    expect(matchesTransaction(actualTx!, expected)).to.equal(true);
    expect(matchingPaymentEvent(receipt!.logs, expected)).not.to.equal(null);
    const stored = await processor.payments(reference);
    expect(stored.sender).to.equal(payer.address); expect(stored.amount).to.equal(amount);
  });
  it('rejects duplicate, expired, zero-value and invalid-recipient payments', async function () {
    const { payer, recipient, processor, deadline } = await setup(); const reference = ref(payer.address, 'duplicate');
    const [, , , attacker] = await ethers.getSigners();
    await expect(processor.connect(attacker).payNative(recipient.address, reference, deadline, { value: 1 })).to.be.revertedWithCustomError(processor, 'InvalidReference');
    await processor.connect(payer).payNative(recipient.address, reference, deadline, { value: 1 });
    await expect(processor.connect(payer).payNative(recipient.address, reference, deadline, { value: 1 })).to.be.revertedWithCustomError(processor, 'DuplicateReference');
    await expect(processor.connect(payer).payNative(recipient.address, ref(payer.address, 'expired'), 1, { value: 1 })).to.be.revertedWithCustomError(processor, 'PaymentExpired');
    await expect(processor.connect(payer).payNative(recipient.address, ref(payer.address, 'zero'), deadline, { value: 0 })).to.be.revertedWithCustomError(processor, 'InvalidAmount');
    await expect(processor.connect(payer).payNative(ethers.ZeroAddress, ref(payer.address, 'bad'), deadline, { value: 1 })).to.be.revertedWithCustomError(processor, 'InvalidAddress');
  });
  it('only processes approved tokens and restricts token administration', async function () {
    const { admin, payer, recipient, attacker, processor, token, deadline } = await setup(); const address = await token.getAddress(), amount = ethers.parseEther('2');
    await token.connect(payer).approve(await processor.getAddress(), amount);
    await expect(processor.connect(payer).payToken(address, recipient.address, amount, ref(payer.address, 'token-one'), deadline)).to.be.revertedWithCustomError(processor, 'TokenNotApproved');
    await expect(processor.connect(attacker).setTokenApproval(address, true)).to.be.revert(ethers);
    await processor.connect(admin).setTokenApproval(address, true);
    await expect(processor.connect(payer).payToken(address, recipient.address, amount, ref(payer.address, 'token-one'), deadline)).to.emit(processor, 'PaymentProcessed').withArgs(ref(payer.address, 'token-one'), payer.address, recipient.address, address, amount);
    expect(await token.balanceOf(recipient.address)).to.equal(amount);
  });
  it('pauses new payments without granting withdrawal powers', async function () {
    const { payer, recipient, attacker, processor, deadline } = await setup();
    await expect(processor.connect(attacker).pause()).to.be.revert(ethers);
    await processor.pause();
    await expect(processor.connect(payer).payNative(recipient.address, ref(payer.address, 'paused'), deadline, { value: 1 })).to.be.revertedWithCustomError(processor, 'EnforcedPause');
    await processor.unpause();
    await processor.connect(payer).payNative(recipient.address, ref(payer.address, 'unpaused'), deadline, { value: 1 });
    expect(await ethers.provider.getBalance(await processor.getAddress())).to.equal(0n);
  });
  it('rolls back rejected transfers and blocks reentrancy', async function () {
    const { payer, processor, deadline } = await setup();
    const rejecting = await ethers.deployContract('RejectingReceiver'); const rejectRef = ref(payer.address, 'reject');
    await expect(processor.connect(payer).payNative(await rejecting.getAddress(), rejectRef, deadline, { value: 100 })).to.be.revertedWithCustomError(processor, 'NativeTransferFailed');
    expect((await processor.payments(rejectRef)).sender).to.equal(ethers.ZeroAddress);
    const reentrant = await ethers.deployContract('ReentrantReceiver', [await processor.getAddress()]);
    await processor.connect(payer).payNative(await reentrant.getAddress(), ref(payer.address, 'outer'), deadline, { value: 100 });
    expect(await reentrant.reentrySucceeded()).to.equal(false);
    expect((await processor.payments(ref(await reentrant.getAddress(), 'nested'))).sender).to.equal(ethers.ZeroAddress);
  });
});
