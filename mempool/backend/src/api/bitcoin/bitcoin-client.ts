import config from '../../config';
const bitcoin = require('../../rpc-api/index');
import { BitcoinRpcCredentials } from './bitcoin-api-abstract-factory';
import { isVerge } from '../verge/runtime';
import { parseVergePosRpcJson, parseVergeRpcJson } from '../verge/amounts';
import { adaptVergeRpcClient } from '../verge/rpc';

const nodeRpcCredentials: BitcoinRpcCredentials = {
  host: config.CORE_RPC.HOST,
  port: config.CORE_RPC.PORT,
  user: config.CORE_RPC.USERNAME,
  pass: config.CORE_RPC.PASSWORD,
  timeout: config.CORE_RPC.TIMEOUT,
  cookie: config.CORE_RPC.COOKIE ? config.CORE_RPC.COOKIE_PATH : undefined,
};

const client = new bitcoin.Client({ ...nodeRpcCredentials, parseResponse: isVerge ? parseVergeRpcJson : undefined });
export default isVerge ? adaptVergeRpcClient(client) : client;

/** Separate transport budget for the background PoS collector. */
export function createVergeHealthRpc() {
  return new bitcoin.Client({
    ...nodeRpcCredentials,
    timeout: Math.min(nodeRpcCredentials.timeout || 5000, 5000),
    parseResponse: parseVergePosRpcJson,
    responseLimit: 256 * 1024,
  });
}
