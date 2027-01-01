//! Capp lifecycle trait, mount config, and `export_capp!` helper macro.

use crate::json::parse_json;
use crate::wire::HostMessage;

#[derive(Clone, Debug, Default)]
pub struct MountConfig {
    pub instance_id: String,
    pub platform: String,
    pub host_version: String,
    pub user_id: String,
    pub display_name: String,
    pub channel_id: String,
    pub supported_features: Vec<String>,
}

impl MountConfig {
    pub fn from_json(src: &str) -> Self {
        let mut cfg = Self::default();
        if let Some(val) = parse_json(src) {
            if let Some(s) = val.get("instanceId").and_then(|v| v.as_str()) {
                cfg.instance_id = s.to_owned();
            }
            if let Some(s) = val.get("platform").and_then(|v| v.as_str()) {
                cfg.platform = s.to_owned();
            }
            if let Some(s) = val.get("hostVersion").and_then(|v| v.as_str()) {
                cfg.host_version = s.to_owned();
            }
            if let Some(u) = val.get("user") {
                if let Some(s) = u.get("scopedId").and_then(|v| v.as_str()) {
                    cfg.user_id = s.to_owned();
                }
                if let Some(s) = u.get("displayName").and_then(|v| v.as_str()) {
                    cfg.display_name = s.to_owned();
                }
            }
            if let Some(c) = val.get("channel") {
                if let Some(s) = c.get("scopedId").and_then(|v| v.as_str()) {
                    cfg.channel_id = s.to_owned();
                }
            }
            if let Some(arr) = val.get("supportedFeatures").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        cfg.supported_features.push(s.to_owned());
                    }
                }
            }
        }
        cfg
    }

    pub fn supports(&self, feature: &str) -> bool {
        self.supported_features.iter().any(|f| f == feature)
    }
}

pub trait Capp: Default + 'static {
    fn mount(&mut self, cfg: &MountConfig);
    fn on_message(&mut self, msg: HostMessage);
    fn on_timer(&mut self, _timer_id: u32) {}
    fn unmount(&mut self) {}
}
