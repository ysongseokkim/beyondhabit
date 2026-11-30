// 서버와 공유하는 판정 규칙·템플릿(supabase/functions/_shared)을 앱에서도 쓰기 위한 설정
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const sharedRoot = path.resolve(projectRoot, "../../supabase/functions/_shared");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [...(config.watchFolders ?? []), sharedRoot];
config.resolver.extraNodeModules = { ...(config.resolver.extraNodeModules ?? {}), "@shared": sharedRoot };

module.exports = config;
