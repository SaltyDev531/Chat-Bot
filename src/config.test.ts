import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadChannelConfig } from './config.ts';

test('requires a valid channel and disables the timer by default', () => {
    assert.throws(() => loadChannelConfig({}), /TWITCH_CHANNEL_LOGIN/);
    assert.throws(() => loadChannelConfig({ TWITCH_CHANNEL_LOGIN: 'https://twitch.tv/channel' }), /TWITCH_CHANNEL_LOGIN/);
    assert.deepEqual(loadChannelConfig({ TWITCH_CHANNEL_LOGIN: ' #Example_Channel ' }), {
        channelLogin: 'example_channel',
        autoCommands: [],
        autoMinLines: 5,
        autoWindowMs: 600_000,
        autoCooldownMs: 1_200_000,
    });
});

test('normalizes command names and reads timing settings', () => {
    assert.deepEqual(loadChannelConfig({
        TWITCH_CHANNEL_LOGIN: 'example_channel',
        TWITCH_AUTO_COMMANDS: '!Hello, links, HELLO',
        TWITCH_AUTO_MIN_LINES: '3',
        TWITCH_AUTO_WINDOW_SECONDS: '60',
        TWITCH_AUTO_COOLDOWN_SECONDS: '30',
    }), {
        channelLogin: 'example_channel',
        autoCommands: ['hello', 'links'],
        autoMinLines: 3,
        autoWindowMs: 60_000,
        autoCooldownMs: 30_000,
    });
});

test('rejects invalid command names and timer settings', () => {
    const env = { TWITCH_CHANNEL_LOGIN: 'example_channel' };
    assert.throws(() => loadChannelConfig({ ...env, TWITCH_AUTO_COMMANDS: 'bad name' }), /TWITCH_AUTO_COMMANDS/);
    assert.throws(() => loadChannelConfig({ ...env, TWITCH_AUTO_COMMANDS: 'hello,!Regular' }), /built-in command !regular/);
    assert.throws(() => loadChannelConfig({ ...env, TWITCH_AUTO_MIN_LINES: '0' }), /TWITCH_AUTO_MIN_LINES/);
    assert.throws(() => loadChannelConfig({ ...env, TWITCH_AUTO_WINDOW_SECONDS: '1.5' }), /TWITCH_AUTO_WINDOW_SECONDS/);
    assert.throws(() => loadChannelConfig({ ...env, TWITCH_AUTO_COOLDOWN_SECONDS: '9007199254740992' }), /TWITCH_AUTO_COOLDOWN_SECONDS/);
});
