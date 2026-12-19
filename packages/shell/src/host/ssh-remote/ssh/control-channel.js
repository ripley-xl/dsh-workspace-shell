import { EventEmitter } from 'node:events';

import { getLogger } from '../../logging.js';
import { execJson, execRemote } from './exec.js';
import { LoopbackGateway } from './gateway.js';
import { uploadFile } from './sftp.js';
import { SshRemoteError } from './errors.js';

const log = getLogger('ssh-remote.channel');

export class SshControlChannel extends EventEmitter {
  constructor(client, config, options = {}) {
    super();
    this.client = client;
    this.config = config;
    this.resources = options.resources ?? [];
    this.closed = false;
    this.gateways = new Set();
    this.lastError = null;
    this.openedAt = Date.now();
    this.onClientClose = () => {
      this.closed = true;
      for (const gateway of [...this.gateways]) void gateway.close();
      for (const resource of this.resources) {
        void Promise.resolve(resource.close()).catch((cause) => {
          log.warn('failed to close SSH channel resource after client close', {
            event: 'channel.resource-close.failed', host: config.hostname, port: config.port, error: cause,
          });
        });
      }
      log.info('SSH control channel closed', {
        event: 'channel.closed', host: config.hostname, port: config.port,
        uptimeMs: Date.now() - this.openedAt, source: 'client',
        ...(this.lastError ? { error: this.lastError } : {}),
      });
      this.emit('close', { source: 'client', error: this.lastError, uptimeMs: Date.now() - this.openedAt });
    };
    this.onClientError = (error) => {
      this.lastError = error ?? this.lastError;
      log.warn('SSH control channel error', {
        event: 'channel.error', host: config.hostname, port: config.port, error,
      });
      if (!this.closed) this.emit('transportError', error);
    };
    client.once('close', this.onClientClose);
    client.on('error', this.onClientError);
  }

  assertOpen() {
    if (this.closed) {
      throw new SshRemoteError('SSH_CONNECTION_FAILED', 'The SSH control channel is closed.');
    }
  }

  async exec(request, options) {
    this.assertOpen();
    return execRemote(this.client, request, options);
  }

  async execJson(request, options) {
    this.assertOpen();
    return execJson(this.client, request, options);
  }

  async upload(localPath, remotePath, options) {
    this.assertOpen();
    return uploadFile(this.client, localPath, remotePath, options);
  }

  createLoopbackGateway(options) {
    this.assertOpen();
    const gateway = new LoopbackGateway(this.client, options);
    this.gateways.add(gateway);
    gateway.once('close', () => this.gateways.delete(gateway));
    return gateway;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.client.off('close', this.onClientClose);
    for (const gateway of [...this.gateways]) await gateway.close();
    this.gateways.clear();
    try {
      this.client.end();
    } finally {
      this.client.destroy();
    }
    await Promise.allSettled(this.resources.map((resource) => resource.close()));
    log.info('SSH control channel closed locally', {
      event: 'channel.closed', host: this.config.hostname, port: this.config.port,
      uptimeMs: Date.now() - this.openedAt, source: 'local',
    });
    this.resources = [];
    this.emit('close', { source: 'local', error: null, uptimeMs: Date.now() - this.openedAt });
  }
}
