import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BUILTIN_PRESETS,
  DEFAULT_SETTINGS,
  AppStore,
  cleanSpeechLocally,
  applyVocabularyAndSnippets,
  normalizeVercelBaseUrl,
} from '../electron/store';
import { testProviderConnection } from '../electron/providers/tester';
import {
  resolveVercelStreamingModel,
  sttProviderConfigured,
  buildMaiProviderOptions,
} from '../electron/providers/stt';
import { llmProviderConfigured } from '../electron/providers/llm';
import {
  AccountHealthTracker,
  buildSettingsForAccount,
  buildSttExecutionPlan,
  resolveContextMatch,
  shouldSkipCloudLlmForShortUtterance,
  estimateDictationCostUsd,
} from '../electron/providers/router';
import {
  extractWavPcm,
  buildCloudflareAiUrl,
  deriveVercelTranscriptionUrls,
  extractChatMessageText,
  extractGeminiResponseText,
  sanitizeLlmOutput,
  audioExtensionForMime,
} from '../electron/providers/http';
import { gatewayApiKey, loadEnvFiles } from '../electron/env';

function makeWavBuffer(pcmBytes: Buffer, sampleRate: number = 16000, extraChunk?: { id: string; data: Buffer }): Buffer {
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'ascii');
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8); // PCM
  fmt.writeUInt16LE(1, 10); // mono
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(sampleRate * 2, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);

  const chunks: Buffer[] = [fmt];
  if (extraChunk) {
    const pad = extraChunk.data.length % 2;
    const header = Buffer.alloc(8);
    header.write(extraChunk.id, 0, 'ascii');
    header.writeUInt32LE(extraChunk.data.length, 4);
    chunks.push(header, extraChunk.data);
    if (pad) chunks.push(Buffer.alloc(1));
  }

  const dataHeader = Buffer.alloc(8);
  dataHeader.write('data', 0, 'ascii');
  dataHeader.writeUInt32LE(pcmBytes.length, 4);
  chunks.push(dataHeader, pcmBytes);

  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WAVE', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

async function runTests() {
  console.log('🧪 Starting OpenHandy Pipeline & Edge-Case Verification Tests...\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openhandy-test-'));

  try {
    // Test 1: Isolated Store & Default Settings (never mutates ~/.open-handy)
    console.log('Test 1: Isolated Store & Default Settings');
    const store = new AppStore(tmpDir);
    const settings = store.getSettings();
    assert.strictEqual(settings.hotkey, 'LeftControl');
    assert.strictEqual(settings.autoPaste, true);
    assert.strictEqual(settings.copyToClipboard, true);
    assert.ok(settings.presets.length >= 5, 'Should have at least 5 built-in presets');
    console.log('  ✅ Default settings & isolated storage passed');

    // Test 2: Settings updates, Vercel URL normalization & atomic file permissions
    console.log('Test 2: Settings updates, URL normalization & permissions');
    const updated = store.updateSettings({
      copyToClipboard: false,
      activeSttProvider: 'azure',
      vercel: { ...settings.vercel, baseUrl: 'https://gateway.ai.vercel.com/v1/' },
    });
    assert.strictEqual(updated.copyToClipboard, false);
    assert.strictEqual(updated.activeSttProvider, 'azure');
    assert.strictEqual(updated.vercel.baseUrl, 'https://ai-gateway.vercel.sh/v1');
    assert.strictEqual(normalizeVercelBaseUrl('https://api.vercel.ai/v1'), 'https://ai-gateway.vercel.sh/v1');
    assert.strictEqual(normalizeVercelBaseUrl('https://custom.gw.example/v1/'), 'https://custom.gw.example/v1');
    const mode = fs.statSync(path.join(tmpDir, 'settings.json')).mode & 0o777;
    assert.strictEqual(mode, 0o600, `Expected settings.json mode 0600, got ${mode.toString(8)}`);
    console.log('  ✅ Settings update, normalization & 0600 permissions passed');

    // Test 3: Built-in preset customization persists across restart & can be reset
    console.log('Test 3: Customized built-in preset persistence & reset');
    const editedPresets = store.getSettings().presets.map((p) =>
      p.id === 'clean' ? { ...p, systemPrompt: 'CUSTOM PROMPT TEXT', customized: true } : p
    );
    store.updateSettings({ presets: editedPresets });
    const reloadedStore = new AppStore(tmpDir);
    const reloadedClean = reloadedStore.getSettings().presets.find((p) => p.id === 'clean');
    assert.strictEqual(reloadedClean?.systemPrompt, 'CUSTOM PROMPT TEXT', 'Customized built-in preset must survive restart');
    const resetPresets = reloadedStore.getSettings().presets.map((p) =>
      p.id === 'clean' ? { ...p, customized: false } : p
    );
    reloadedStore.updateSettings({ presets: resetPresets });
    const restoredClean = reloadedStore.getSettings().presets.find((p) => p.id === 'clean');
    assert.strictEqual(restoredClean?.systemPrompt, BUILTIN_PRESETS[0].systemPrompt, 'Resetting built-in preset must restore default prompt');
    console.log('  ✅ Built-in preset edit persistence & reset passed');

    // Test 4: History management & async flush
    console.log('Test 4: History management & usage tracking');
    const testRecord = {
      id: `test_${Date.now()}`,
      timestamp: Date.now(),
      durationSeconds: 3,
      rawTranscript: 'hello this is a test',
      finalOutput: 'Hello, this is a test.',
      sttProvider: 'groq' as const,
      sttModel: 'whisper-large-v3-turbo',
      llmProvider: 'none' as const,
      presetId: 'clean',
      presetName: 'Clean & Polish',
      charCount: 22,
      wordCount: 5,
    };
    store.addHistoryRecord(testRecord);
    assert.strictEqual(store.getHistory()[0].id, testRecord.id);
    assert.strictEqual(store.getUsageStats().totalDictations, 1);
    store.deleteHistoryRecord(testRecord.id);
    assert.ok(store.getHistory().every((r) => r.id !== testRecord.id));
    await store.flush();
    assert.ok(fs.existsSync(path.join(tmpDir, 'history.json')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'usage.json')));
    console.log('  ✅ History management & flush passed');

    // Test 5: Provider tester & configuration checks (including whitespace-only keys)
    console.log('Test 5: Provider configuration & tester validation');
    // Preload .env first so deleting the env var keeps it unset during this test block
    loadEnvFiles();
    const origEnvKey = process.env.AI_GATEWAY_API_KEY;
    delete process.env.AI_GATEWAY_API_KEY;
    try {
      const azureRes = await testProviderConnection('azure', DEFAULT_SETTINGS);
      assert.strictEqual(azureRes.success, false);
      assert.ok(azureRes.message.includes('required'));

      const groqRes = await testProviderConnection('groq', DEFAULT_SETTINGS);
      assert.strictEqual(groqRes.success, false);

      const vercelRes = await testProviderConnection('vercel', {
        ...DEFAULT_SETTINGS,
        vercel: { ...DEFAULT_SETTINGS.vercel, apiKey: '   ' },
      });
      assert.strictEqual(vercelRes.success, false);

      assert.strictEqual(
        sttProviderConfigured({ ...DEFAULT_SETTINGS, activeSttProvider: 'groq', groq: { ...DEFAULT_SETTINGS.groq, apiKey: '   ' } }),
        false,
        'Whitespace-only API key must not be treated as configured'
      );
      assert.strictEqual(
        llmProviderConfigured({ ...DEFAULT_SETTINGS, activeLlmProvider: 'none' }),
        true
      );
      assert.strictEqual(
        llmProviderConfigured({ ...DEFAULT_SETTINGS, activeLlmProvider: 'openai', openai: { ...DEFAULT_SETTINGS.openai, apiKey: '' } }),
        false
      );

      // Explicit settings key must take precedence over env fallback
      process.env.AI_GATEWAY_API_KEY = 'env-key-123';
      assert.strictEqual(gatewayApiKey(''), 'env-key-123');
      assert.strictEqual(gatewayApiKey('  settings-key-456  '), 'settings-key-456');
    } finally {
      if (origEnvKey !== undefined) {
        process.env.AI_GATEWAY_API_KEY = origEnvKey;
      } else {
        delete process.env.AI_GATEWAY_API_KEY;
      }
    }
    console.log('  ✅ Provider validator & key precedence passed');

    // Test 6: Built-in presets structure
    console.log('Test 6: Built-in presets structure');
    const cleanPreset = BUILTIN_PRESETS.find((p) => p.id === 'clean');
    assert.ok(cleanPreset);
    assert.ok(cleanPreset.systemPrompt.includes('filler words'));
    assert.ok(cleanPreset.systemPrompt.includes('self-corrections'));
    assert.ok(cleanPreset.systemPrompt.includes('second time'));
    console.log('  ✅ Presets verified');

    // Test 7: Fast Local Speech Cleaner & Polisher (core + regression edge cases)
    console.log('Test 7: Local speech polisher & edge cases');
    assert.strictEqual(cleanSpeechLocally('um hello uh world er test'), 'Hello world test');
    assert.strictEqual(cleanSpeechLocally("let's get LLM, you know, polishing good"), "Let's get LLM polishing good");
    assert.strictEqual(cleanSpeechLocally("Good. um, let's do that with on-device AI."), "Good. Let's do that with on-device AI.");
    assert.strictEqual(cleanSpeechLocally('Write the twin- the- the pinned tweet'), 'Write the pinned tweet');
    assert.strictEqual(cleanSpeechLocally('it it will will work'), 'It will work');
    assert.strictEqual(cleanSpeechLocally('it will, it will actually work'), 'It will actually work');
    assert.strictEqual(cleanSpeechLocally('the the the cat'), 'The cat');
    assert.strictEqual(cleanSpeechLocally('umm hello uhhh world'), 'Hello world');

    // Regression checks: must NOT destroy legitimate English words/phrases!
    assert.strictEqual(cleanSpeechLocally('Bullet trains in Japan are fast.'), 'Bullet trains in Japan are fast.');
    assert.strictEqual(cleanSpeechLocally('Dash to the store right now.'), 'Dash to the store right now.');
    assert.strictEqual(cleanSpeechLocally('I enjoy fruits, like apples and oranges.'), 'I enjoy fruits, like apples and oranges.');
    assert.strictEqual(cleanSpeechLocally('I would like, if possible, to go.'), 'I would like, if possible, to go.');
    assert.strictEqual(cleanSpeechLocally('He was, like, really fast.'), 'He was really fast.');
    assert.strictEqual(cleanSpeechLocally('We went to the ER yesterday.'), 'We went to the ER yesterday.');
    assert.strictEqual(cleanSpeechLocally('She had had enough of that that day.'), 'She had had enough of that that day.');
    assert.strictEqual(cleanSpeechLocally('We handle pre- and post-processing cleanly.'), 'We handle pre- and post-processing cleanly.');
    assert.strictEqual(cleanSpeechLocally('Send it to Bob, I mean Sarah.'), 'Send it to Bob, I mean Sarah.');
    assert.strictEqual(cleanSpeechLocally('Line one.\n\nLine two.'), 'Line one.\n\nLine two.');
    console.log('  ✅ Local speech polisher edge cases passed');

    // Test 8: Smart On-Device List Formatting
    console.log('Test 8: Smart On-Device List Formatting');
    assert.strictEqual(
      cleanSpeechLocally('First, buy milk. Second, walk the dog. Third, call mom.'),
      '1. Buy milk\n2. Walk the dog\n3. Call mom'
    );
    assert.strictEqual(
      cleanSpeechLocally('Bullet: check server. Bullet: restart service.'),
      '- Check server\n- Restart service.'
    );
    assert.strictEqual(
      cleanSpeechLocally('Tasks to do: buy groceries, clean kitchen, and walk dog.'),
      'Tasks to do:\n\n- Buy groceries\n- Clean kitchen\n- Walk dog'
    );
    const userTest = cleanSpeechLocally(
      "First of all, let's get LLM, you know, polishing good. um, let's do that with the on-device AI. But also, if you remove ums and it when I talk in like a list and do this, this, and this, it should make it a list."
    );
    assert.ok(!userTest.includes('you know'));
    assert.ok(!userTest.includes('um,'));
    assert.ok(userTest.includes('on-device'));
    console.log('  ✅ Smart list formatting passed');

    // Test 9: MAI Transcribe 2.5 & Vercel URL derivation & WAV chunk parser
    console.log('Test 9: MAI 2.5 routing, URL derivation & RIFF/WAVE chunk parser');
    assert.strictEqual(DEFAULT_SETTINGS.vercel.sttModel, 'microsoft/mai-transcribe-2.5');
    assert.strictEqual(resolveVercelStreamingModel('microsoft/mai-transcribe-2.5'), null);
    assert.strictEqual(
      resolveVercelStreamingModel('microsoft/mai-transcribe-2-streaming'),
      'microsoft/mai-transcribe-2-streaming'
    );
    assert.deepStrictEqual(deriveVercelTranscriptionUrls('https://ai-gateway.vercel.sh/v1'), {
      restUrl: 'https://ai-gateway.vercel.sh/v4/ai/transcription-model',
      wsUrl: 'wss://ai-gateway.vercel.sh/v4/ai/transcription-model',
    });
    assert.deepStrictEqual(deriveVercelTranscriptionUrls('https://proxy.example.com/v1'), {
      restUrl: 'https://proxy.example.com/v4/ai/transcription-model',
      wsUrl: 'wss://proxy.example.com/v4/ai/transcription-model',
    });

    // Test WAV parser with extra JUNK/LIST chunk before `data`
    const pcmSample = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const wavWithList = makeWavBuffer(pcmSample, 16000, { id: 'JUNK', data: Buffer.from('odd') });
    const parsedWav = extractWavPcm(wavWithList);
    assert.ok(parsedWav, 'Should parse WAV containing JUNK chunk before data');
    assert.strictEqual(parsedWav.sampleRate, 16000);
    assert.ok(parsedWav.pcm.equals(pcmSample), 'Extracted PCM should match exact data chunk bytes');
    console.log('  ✅ MAI 2.5 routing & WAV parser passed');

    // Test 10: Cloudflare AI Gateway URL, Gemini thought filtering, LLM output sanitization
    console.log('Test 10: Cloudflare AI Gateway URL, Gemini parts & LLM output sanitizer');
    assert.strictEqual(
      buildCloudflareAiUrl('acct123', '@cf/openai/whisper', ''),
      'https://api.cloudflare.com/client/v4/accounts/acct123/ai/run/@cf/openai/whisper'
    );
    assert.strictEqual(
      buildCloudflareAiUrl('acct123', '@cf/openai/whisper-large-v3-turbo', 'https://gateway.ai.cloudflare.com/v1/acct123/my-gw'),
      'https://gateway.ai.cloudflare.com/v1/acct123/my-gw/workers-ai/@cf/openai/whisper-large-v3-turbo'
    );
    assert.strictEqual(
      buildCloudflareAiUrl('acct123', '@cf/meta/llama-3.3-70b-instruct', 'https://gateway.ai.cloudflare.com/v1/acct123/my-gw/workers-ai/'),
      'https://gateway.ai.cloudflare.com/v1/acct123/my-gw/workers-ai/@cf/meta/llama-3.3-70b-instruct'
    );

    assert.strictEqual(
      extractChatMessageText([{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }]),
      'Hello world'
    );
    assert.deepStrictEqual(
      extractGeminiResponseText({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Internal reasoning...' },
                { text: 'Final clean transcript.' },
              ],
            },
          },
        ],
      }),
      { text: 'Final clean transcript.' }
    );
    assert.deepStrictEqual(
      extractGeminiResponseText({ promptFeedback: { blockReason: 'SAFETY' } }),
      { text: '', blockReason: 'SAFETY' }
    );
    assert.strictEqual(
      sanitizeLlmOutput('<think>Analyzing grammar...</think>\n"Hello world."', 'hello world'),
      'Hello world.'
    );
    assert.strictEqual(
      sanitizeLlmOutput('"Hello world."', '"hello world"'),
      '"Hello world."'
    );
    assert.strictEqual(audioExtensionForMime('audio/ogg;codecs=opus'), 'ogg');
    assert.strictEqual(audioExtensionForMime('audio/mpeg'), 'mp3');
    console.log('  ✅ Cloudflare, Gemini & LLM sanitizer passed');

    // Test 11: Multi-Account Vault, Profiles & Health-Aware Failover
    console.log('Test 11: Multi-Account Vault, Profiles & Health-Aware Failover');
    store.upsertAccount(
      {
        id: 'acct_work_vercel',
        label: 'Work Vercel',
        provider: 'vercel',
        enabled: true,
        priority: 1,
        sttModel: 'microsoft/mai-transcribe-2.5',
      },
      'secret-work-vercel'
    );
    store.upsertAccount(
      {
        id: 'acct_personal_groq',
        label: 'Personal Groq',
        provider: 'groq',
        enabled: true,
        priority: 2,
        sttModel: 'whisper-large-v3-turbo',
      },
      'secret-personal-groq'
    );
    assert.strictEqual(store.getAccountSecret('acct_work_vercel'), 'secret-work-vercel');
    store.updateSettings({
      activeSttAccountId: 'acct_work_vercel',
      failoverAccountIds: ['acct_personal_groq'],
      autoFailover: true,
    });
    const health = new AccountHealthTracker();
    const planNormal = buildSttExecutionPlan(store.getSettings(), store, health);
    assert.strictEqual(planNormal[0].accountId, 'acct_work_vercel');
    assert.strictEqual(planNormal[0].settings.vercel.apiKey, 'secret-work-vercel');
    // Simulate 429 rate-limit on primary account -> failover promotes Personal Groq ahead of cooled-down account
    health.recordFailure('account:acct_work_vercel', 'Vercel Gateway STT error (429): rate limit');
    assert.strictEqual(health.isInCooldown('account:acct_work_vercel'), true);
    const planAfter429 = buildSttExecutionPlan(store.getSettings(), store, health);
    assert.notStrictEqual(planAfter429[0].accountId, 'acct_work_vercel', 'Cooled-down primary should be demoted behind healthy failover');

    // Workspace profile switching (Offline mode forces local STT + no LLM)
    const offlineSettings = store.applyProfile('offline');
    assert.strictEqual(offlineSettings.activeSttProvider, 'local');
    assert.strictEqual(offlineSettings.activeLlmProvider, 'none');
    const offlinePlan = buildSttExecutionPlan(offlineSettings, store, health);
    assert.strictEqual(offlinePlan.length, 1);
    assert.strictEqual(offlinePlan[0].provider, 'local');

    // Account overlay check & delete
    const overlay = buildSettingsForAccount(DEFAULT_SETTINGS, store.getSettings().accounts[0], 'secret-xyz', 'stt');
    assert.strictEqual(overlay.vercel.apiKey, 'secret-xyz');
    store.deleteAccount('acct_work_vercel');
    assert.strictEqual(store.getAccountSecret('acct_work_vercel'), '');
    console.log('  ✅ Multi-account vault, profiles & failover passed');

    // Test 12: Context-Aware App Matching, Smart Short-Utterance Routing & Cost Estimator
    console.log('Test 12: App-Aware Matching, Short-Utterance Routing & Cost Estimator');
    const appSettings = { ...DEFAULT_SETTINGS, appMatchingEnabled: true };
    const ideMatch = resolveContextMatch({ app: 'Cursor', pid: 100, bundleId: 'com.todesktop.cursor' }, appSettings);
    assert.strictEqual(ideMatch.presetId, 'code');
    const mailMatch = resolveContextMatch({ app: 'Mail', pid: 101, bundleId: 'com.apple.mail' }, appSettings);
    assert.strictEqual(mailMatch.presetId, 'email');
    assert.strictEqual(shouldSkipCloudLlmForShortUtterance('sounds good see you at five', BUILTIN_PRESETS[0], DEFAULT_SETTINGS), true);
    assert.strictEqual(shouldSkipCloudLlmForShortUtterance('let us meet at three actually make it four', BUILTIN_PRESETS[0], DEFAULT_SETTINGS), false);
    assert.ok(estimateDictationCostUsd('vercel', 'microsoft/mai-transcribe-2.5', 3600) > 0.09);
    assert.strictEqual(estimateDictationCostUsd('local', 'macOS Speech', 3600), 0);
    console.log('  ✅ App-aware matching, smart routing & cost estimator passed');

    // Test 13: MAI 2.5 Provider Options, Dictionary/Snippets & Spoken Editing Commands
    console.log('Test 13: MAI 2.5 Options, Dictionary/Snippets & Spoken Commands');
    const maiOpts = buildMaiProviderOptions({
      ...DEFAULT_SETTINGS,
      language: 'en-US',
      maiStyle: 'clean',
      maiDiarization: true,
      vocabulary: [{ term: 'Versacell', replacement: 'Vercel' }, { term: 'OpenHandy' }],
    });
    assert.ok(maiOpts?.azure);
    assert.strictEqual(maiOpts!.azure.language, 'en-US');
    assert.strictEqual(maiOpts!.azure.style, 'clean');
    assert.strictEqual(maiOpts!.azure.diarization.enabled, true);
    assert.deepStrictEqual(maiOpts!.azure.keywords, ['Vercel', 'OpenHandy']);

    const vocabApplied = applyVocabularyAndSnippets(
      'I deployed on Versacell using my calendar link today.',
      [{ term: 'Versacell', replacement: 'Vercel' }],
      [{ id: 's1', trigger: 'my calendar link', expansion: 'https://cal.com/me', enabled: true }]
    );
    assert.strictEqual(vocabApplied, 'I deployed on Vercel using https://cal.com/me today.');

    assert.strictEqual(cleanSpeechLocally('hello world new line second line'), 'Hello world\nSecond line');
    assert.strictEqual(cleanSpeechLocally('meet at 3, wait no, 4 pm'), 'Meet at 4 pm');
    console.log('  ✅ MAI 2.5 options, dictionary/snippets & voice commands passed');

    // Test 14: Failed-Audio Recovery Queue
    console.log('Test 14: Failed-Audio Recovery Queue');
    const savedFail = store.saveFailedAudio(Buffer.from('RIFFfakeaudio'), {
      durationSeconds: 4.2,
      mimeType: 'audio/wav',
      error: 'Network timeout',
      provider: 'Work Vercel',
      targetApp: 'Slack',
    });
    assert.strictEqual(store.getFailedAudios().length, 1);
    const loadedFail = store.readFailedAudioBuffer(savedFail.id);
    assert.ok(loadedFail && loadedFail.buffer.toString() === 'RIFFfakeaudio');
    store.removeFailedAudio(savedFail.id);
    assert.strictEqual(store.getFailedAudios().length, 0);
    console.log('  ✅ Failed-audio recovery queue passed');

    console.log('\n🎉 ALL 14 PIPELINE, MULTI-ACCOUNT & EDGE-CASE TEST SUITES PASSED SUCCESSFULLY!\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
