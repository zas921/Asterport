import assert from 'node:assert/strict';
import test from 'node:test';

import { assessRuntime } from '../packages/runtime-core/src/admission.ts';

// These synthetic descriptors exercise admission contracts, not live Agent compatibility.
function approvedRuntime(overrides = {}) {
  const { capabilities = {}, ...descriptorOverrides } = overrides;
  return {
    runtimeId: 'fixture-runtime',
    runtimeVersion: '1.0.0',
    adapterVersion: '1.0.0',
    contractVersion: 1,
    deploymentApproved: true,
    conformanceReportRef: 'fixture:conformance-1',
    ...descriptorOverrides,
    capabilities: {
      inputKinds: ['text'],
      structuredOutput: true,
      eventReplay: false,
      additionalInput: true,
      nativePause: false,
      nativeCheckpoint: true,
      nativeResume: true,
      toolInterception: 'all',
      cancellation: 'cooperative',
      modelGateway: 'verified',
      usage: 'reported',
      ...capabilities,
    },
  };
}

function taskRequirements(overrides = {}) {
  return {
    inputKinds: ['text'],
    modelPolicy: 'gateway_required',
    externalExecutionApproved: false,
    needsStructuredOutput: true,
    needsAdditionalInput: true,
    needsNativeResume: true,
    needsToolInterception: true,
    ...overrides,
  };
}

function assertDenied(descriptor, ...requirementArguments) {
  const requirements = requirementArguments.length === 0 ? taskRequirements() : requirementArguments[0];
  const decision = assessRuntime(descriptor, requirements);
  assert.equal(decision.allowed, false);
  assert.ok(Array.isArray(decision.reasons));
  assert.ok(decision.reasons.length > 0, 'denial must explain at least one reason');
  for (const reason of decision.reasons) {
    assert.equal(typeof reason.code, 'string');
    assert.ok(reason.code.trim().length > 0);
    assert.equal(typeof reason.message, 'string');
    assert.ok(reason.message.trim().length > 0);
  }
  return decision;
}

function assertAllowed(descriptor, requirements = taskRequirements()) {
  const decision = assessRuntime(descriptor, requirements);
  assert.equal(decision.allowed, true);
  assert.deepEqual(decision.reasons, []);
  return decision;
}

test('an approved runtime satisfying the task is admitted', () => {
  assertAllowed(approvedRuntime());
});

test('malformed top-level inputs are denied with diagnostic reasons', async (t) => {
  for (const malformed of [null, undefined, [], 'runtime', 42, true]) {
    await t.test(`descriptor ${String(malformed)}`, () => {
      assertDenied(malformed);
    });
    await t.test(`requirements ${String(malformed)}`, () => {
      assertDenied(approvedRuntime(), malformed);
    });
  }
});

test('required descriptor fields cannot be omitted', async (t) => {
  for (const field of Object.keys(approvedRuntime())) {
    await t.test(field, () => {
      const descriptor = approvedRuntime();
      delete descriptor[field];
      assertDenied(descriptor);
    });
  }
});

test('capability declarations must be complete and typed', async (t) => {
  for (const field of Object.keys(approvedRuntime().capabilities)) {
    await t.test(`missing ${field}`, () => {
      const descriptor = approvedRuntime();
      delete descriptor.capabilities[field];
      assertDenied(descriptor);
    });
  }
  for (const malformed of [null, [], 'all']) {
    await t.test(`malformed capabilities ${String(malformed)}`, () => {
      const descriptor = approvedRuntime();
      descriptor.capabilities = malformed;
      assertDenied(descriptor);
    });
  }
  for (const field of ['structuredOutput', 'eventReplay', 'additionalInput', 'nativePause', 'nativeCheckpoint', 'nativeResume']) {
    await t.test(`nonboolean ${field}`, () => {
      assertDenied(approvedRuntime({ capabilities: { [field]: 'false' } }));
    });
  }
});

test('unknown fields, enums and contract versions fail closed', async (t) => {
  const descriptorCases = [
    ['unknown descriptor field', { ...approvedRuntime(), trustMe: true }],
    ['unknown capability field', approvedRuntime({ capabilities: { unrestricted: true } })],
    ['new contract version', approvedRuntime({ contractVersion: 2 })],
    ['string contract version', approvedRuntime({ contractVersion: '1' })],
    ['string approval', approvedRuntime({ deploymentApproved: 'true' })],
    ['unknown input kind', approvedRuntime({ capabilities: { inputKinds: ['telepathy'] } })],
    ['empty input kind declaration', approvedRuntime({ capabilities: { inputKinds: [] } })],
    ['nonarray input kinds', approvedRuntime({ capabilities: { inputKinds: 'text' } })],
    ['unknown interception level', approvedRuntime({ capabilities: { toolInterception: 'trusted' } })],
    ['unknown cancellation level', approvedRuntime({ capabilities: { cancellation: 'instant' } })],
    ['unknown gateway status', approvedRuntime({ capabilities: { modelGateway: 'probably' } })],
    ['unknown usage reporting', approvedRuntime({ capabilities: { usage: 'free' } })],
  ];
  for (const [name, descriptor] of descriptorCases) {
    await t.test(name, () => assertDenied(descriptor));
  }
  const requirementCases = [
    ['unknown requirement field', taskRequirements({ bypass: true })],
    ['unknown model policy', taskRequirements({ modelPolicy: 'anything' })],
    ['unknown required input kind', taskRequirements({ inputKinds: ['telepathy'] })],
    ['nonarray required input kinds', taskRequirements({ inputKinds: 'text' })],
  ];
  for (const field of ['externalExecutionApproved', 'needsStructuredOutput', 'needsAdditionalInput', 'needsNativeResume', 'needsToolInterception']) {
    requirementCases.push([`nonboolean ${field}`, taskRequirements({ [field]: 'false' })]);
  }
  for (const [name, requirements] of requirementCases) {
    await t.test(name, () => assertDenied(approvedRuntime(), requirements));
  }
});

test('self-reported capabilities do not substitute for deployment approval', () => {
  assertDenied(approvedRuntime({ deploymentApproved: false }));
});

test('every required input modality must be supported', () => {
  assertDenied(approvedRuntime(), taskRequirements({ inputKinds: ['text', 'image'] }));
  assertAllowed(approvedRuntime({ capabilities: { inputKinds: ['text', 'image'] } }), taskRequirements({ inputKinds: ['image'] }));
  assertAllowed(approvedRuntime(), taskRequirements({ inputKinds: [] }));
});

test('task capability requirements are enforced independently', async (t) => {
  for (const capabilities of [
    { structuredOutput: false },
    { additionalInput: false },
    { nativeResume: false },
    { toolInterception: 'partial' },
    { toolInterception: 'none' },
  ]) {
    await t.test(JSON.stringify(capabilities), () => {
      assertDenied(approvedRuntime({ capabilities }));
    });
  }
});

test('native resume cannot be declared without a native checkpoint', () => {
  const descriptor = approvedRuntime({ capabilities: { nativeCheckpoint: false, nativeResume: true } });
  assertDenied(descriptor);
  assertDenied(descriptor, taskRequirements({ needsNativeResume: false }));
});

test('gateway-required policy rejects unsupported routing despite external approval', () => {
  const descriptor = approvedRuntime({ capabilities: { modelGateway: 'unsupported' } });
  assertDenied(descriptor);
  assertDenied(descriptor, taskRequirements({ externalExecutionApproved: true }));
});

test('external routing requires both allow_external policy and owner approval', () => {
  const descriptor = approvedRuntime({ capabilities: { modelGateway: 'unsupported' } });
  assertDenied(descriptor, taskRequirements({ modelPolicy: 'allow_external' }));
  assertAllowed(descriptor, taskRequirements({ modelPolicy: 'allow_external', externalExecutionApproved: true }));
  assertAllowed(approvedRuntime(), taskRequirements({ modelPolicy: 'allow_external', externalExecutionApproved: false }));
});

test('external approval cannot override deployment or capability failures', () => {
  const requirements = taskRequirements({ modelPolicy: 'allow_external', externalExecutionApproved: true });
  assertDenied(approvedRuntime({ deploymentApproved: false, capabilities: { modelGateway: 'unsupported' } }), requirements);
  assertDenied(approvedRuntime({ capabilities: { modelGateway: 'unsupported', toolInterception: 'partial' } }), requirements);
});

test('optional task capabilities need not be present when explicitly not required', () => {
  const descriptor = approvedRuntime({ capabilities: {
    structuredOutput: false,
    additionalInput: false,
    nativeCheckpoint: false,
    nativeResume: false,
    toolInterception: 'none',
    cancellation: 'request_only',
    usage: 'unknown',
  } });
  assertAllowed(descriptor, taskRequirements({
    needsStructuredOutput: false,
    needsAdditionalInput: false,
    needsNativeResume: false,
    needsToolInterception: false,
  }));
});

test('independent incompatibilities are reported together', () => {
  const decision = assertDenied(approvedRuntime({ capabilities: {
    structuredOutput: false,
    additionalInput: false,
    toolInterception: 'partial',
    modelGateway: 'unsupported',
  } }), taskRequirements({ inputKinds: ['text', 'image'] }));
  assert.ok(decision.reasons.length >= 5, 'all five independent incompatibilities should be reported');
  assert.ok(new Set(decision.reasons.map((reason) => reason.code)).size >= 5);
});

function freezeDeep(value) {
  for (const child of Object.values(value)) {
    if (child !== null && typeof child === 'object') freezeDeep(child);
  }
  return Object.freeze(value);
}

test('assessment neither mutates inputs nor lets result mutation change later decisions', () => {
  const descriptor = freezeDeep(approvedRuntime({ capabilities: { toolInterception: 'partial' } }));
  const requirements = freezeDeep(taskRequirements());
  const before = structuredClone({ descriptor, requirements });
  const decision = assertDenied(descriptor, requirements);
  decision.reasons[0].message = 'changed by caller';
  decision.reasons.length = 0;
  assert.deepEqual({ descriptor, requirements }, before);
  const next = assertDenied(descriptor, requirements);
  assert.notEqual(next.reasons[0].message, 'changed by caller');
});
