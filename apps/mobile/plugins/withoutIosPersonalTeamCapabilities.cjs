const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withoutIosPersonalTeamCapabilities(config) {
  return withEntitlementsPlist(config, (modConfig) => {
    delete modConfig.modResults["aps-environment"];
    delete modConfig.modResults["com.apple.developer.applesignin"];
    delete modConfig.modResults["com.apple.security.application-groups"];
    // Z3 distribution builds also omit the upstream capabilities but sign their own links.
    if (config.ios?.associatedDomains?.length) {
      modConfig.modResults["com.apple.developer.associated-domains"] = config.ios.associatedDomains;
    } else {
      delete modConfig.modResults["com.apple.developer.associated-domains"];
    }
    return modConfig;
  });
};
