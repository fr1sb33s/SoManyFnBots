#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { SmfbPocStack } from '../lib/smfb-poc-stack.js';

const app = new App();
const account = app.node.tryGetContext('account') ?? process.env.CDK_DEFAULT_ACCOUNT;
const region = app.node.tryGetContext('region') ?? process.env.CDK_DEFAULT_REGION ?? 'us-east-2';
const pocApiKey = app.node.tryGetContext('pocApiKey') ?? process.env.SMFB_POC_API_KEY;
const budgetEmailRaw = app.node.tryGetContext('budgetEmail');
const budgetEmail = typeof budgetEmailRaw === 'string' && budgetEmailRaw.trim() ? budgetEmailRaw.trim() : undefined;
const budgetAmountUsd = Number(app.node.tryGetContext('budgetAmountUsd') ?? '10');

if (!Number.isFinite(budgetAmountUsd) || budgetAmountUsd <= 0) {
  throw new Error('Pass a positive numeric budget like -c budgetAmountUsd=10.');
}

new SmfbPocStack(app, 'SmfbPocStack', {
  env: account ? { account: String(account), region: String(region) } : { region: String(region) },
  pocApiKey: typeof pocApiKey === 'string' ? pocApiKey : undefined,
  budgetEmail,
  budgetAmountUsd,
});
