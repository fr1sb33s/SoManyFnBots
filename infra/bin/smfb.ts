#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { SmfbPocStack } from '../lib/smfb-poc-stack.js';

const app = new App();
const account = app.node.tryGetContext('account') ?? process.env.CDK_DEFAULT_ACCOUNT;
const region = app.node.tryGetContext('region') ?? process.env.CDK_DEFAULT_REGION ?? 'us-east-2';
const googleSecretNameRaw = app.node.tryGetContext('googleSecretName');
const googleSecretName =
  typeof googleSecretNameRaw === 'string' && googleSecretNameRaw.trim() ? googleSecretNameRaw.trim() : undefined;
const googleSecretVersionRaw = app.node.tryGetContext('googleSecretVersion');
const googleSecretVersion =
  typeof googleSecretVersionRaw === 'string' && googleSecretVersionRaw.trim()
    ? googleSecretVersionRaw.trim()
    : undefined;
const cognitoDomainPrefixRaw = app.node.tryGetContext('cognitoDomainPrefix');
const cognitoDomainPrefix =
  typeof cognitoDomainPrefixRaw === 'string' && cognitoDomainPrefixRaw.trim()
    ? cognitoDomainPrefixRaw.trim()
    : undefined;
const budgetEmailRaw = app.node.tryGetContext('budgetEmail');
const budgetEmail = typeof budgetEmailRaw === 'string' && budgetEmailRaw.trim() ? budgetEmailRaw.trim() : undefined;
const budgetAmountUsd = Number(app.node.tryGetContext('budgetAmountUsd') ?? '10');

if (!Number.isFinite(budgetAmountUsd) || budgetAmountUsd <= 0) {
  throw new Error('Pass a positive numeric budget like -c budgetAmountUsd=10.');
}

new SmfbPocStack(app, 'SmfbPocStack', {
  env: account ? { account: String(account), region: String(region) } : { region: String(region) },
  googleSecretName,
  googleSecretVersion,
  cognitoDomainPrefix,
  budgetEmail,
  budgetAmountUsd,
});
