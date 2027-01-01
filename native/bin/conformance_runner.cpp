#include "crypto.hpp"
#include "host.hpp"
#include "json.hpp"
#include "layout.hpp"
#include "policy.hpp"
#include "wamr_runtime.hpp"
#include "wire.hpp"

#include <cstdlib>
#include <ctime>
#include <fstream>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

using namespace mezon::capp;

namespace {

std::vector<uint8_t> read_file_bytes(const std::string& path) {
    std::ifstream ifs(path, std::ios::binary | std::ios::ate);
    if (!ifs.is_open()) {
        throw std::runtime_error("Failed to open file: " + path);
    }
    std::streamsize sz = ifs.tellg();
    ifs.seekg(0, std::ios::beg);
    std::vector<uint8_t> buf(static_cast<size_t>(std::max<std::streamsize>(0, sz)));
    if (sz > 0 && !ifs.read(reinterpret_cast<char*>(buf.data()), sz)) {
        throw std::runtime_error("Failed to read file: " + path);
    }
    return buf;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 3 && std::string(argv[1]) == "--verify-surface2d-b64") {
            auto bytes = base64_decode(argv[2]);
            auto frame = decode_surface2d_frame(bytes.data(), bytes.size());
            auto reencoded = encode_surface2d_frame(frame);
            JsonValue out = JsonValue::object();
            out.set("node_id", JsonValue(frame.node_id));
            out.set("frame_seq", JsonValue(frame.frame_seq));
            out.set("command_count", JsonValue(static_cast<uint64_t>(frame.commands.size())));
            out.set("reencoded_b64", JsonValue(base64_encode(reencoded.data(), reencoded.size())));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc == 3 && std::string(argv[1]) == "--verify-remote-video") {
            auto mza_bytes = read_file_bytes(argv[2]);
            HostLaunchConfig cfg;
            cfg.instance_id = "conf-video-1";
            cfg.user_id = "user-nguyen";
            cfg.display_name = "Nguyen";
            cfg.channel_id = "chan-call";
            cfg.viewport_width = 480.0f;
            cfg.viewport_height = 700.0f;

            auto host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), cfg);

            RemoteVideoTracksSnapshot snap_on;
            snap_on.call_active = true;
            RemoteVideoTrack t1;
            t1.track_id = "track-cam-1";
            t1.participant_scoped_id = "peer-1";
            t1.display_name = "Opponent";
            t1.source = RemoteVideoTrackSource::Camera;
            t1.enabled = true;
            t1.muted = false;
            t1.width = 1280;
            t1.height = 720;
            t1.is_speaking = false;
            snap_on.tracks.push_back(std::move(t1));
            host->set_remote_video_tracks(std::move(snap_on));
            JsonValue bindings_active = host->active_video_tile_bindings_json();

            RemoteVideoTracksSnapshot snap_off;
            snap_off.call_active = true;
            RemoteVideoTrack t2;
            t2.track_id = "track-cam-1";
            t2.participant_scoped_id = "peer-1";
            t2.display_name = "Opponent";
            t2.source = RemoteVideoTrackSource::Camera;
            t2.enabled = false;
            t2.muted = false;
            snap_off.tracks.push_back(std::move(t2));
            host->set_remote_video_tracks(std::move(snap_off));
            JsonValue bindings_disabled = host->active_video_tile_bindings_json();

            JsonValue commits_arr = JsonValue::array();
            for (const auto& c : host->applied_commits) {
                commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
            }

            JsonValue out = JsonValue::object();
            out.set("manifest_id", JsonValue(host->manifest.id));
            out.set("wasm_engine_mode", JsonValue(wamr_engine_mode()));
            out.set("commit_seq", JsonValue(host->view_model.tree.commit_seq()));
            out.set("node_count", JsonValue(static_cast<uint64_t>(host->view_model.tree.node_count())));
            out.set("bindings_active", std::move(bindings_active));
            out.set("bindings_disabled", std::move(bindings_disabled));
            out.set("commits_b64", std::move(commits_arr));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc == 4 && std::string(argv[1]) == "--verify-counter-c") {
            auto mza_bytes = read_file_bytes(argv[2]);
            auto keys_raw = read_file_bytes(argv[3]);
            JsonValue keys_val = parse_json(std::string_view(
                reinterpret_cast<const char*>(keys_raw.data()), keys_raw.size()));

            std::map<std::string, std::string> dev_keys;
            std::map<std::string, std::string> reg_keys;
            if (const auto* d = keys_val.get("developer"); d && d->is_object()) {
                for (const auto& kv : d->as_object()) {
                    if (kv.second.is_string()) dev_keys[kv.first] = kv.second.as_string();
                }
            }
            if (const auto* r = keys_val.get("registry"); r && r->is_object()) {
                for (const auto& kv : r->as_object()) {
                    if (kv.second.is_string()) reg_keys[kv.first] = kv.second.as_string();
                }
            }

            HostLaunchConfig cfg;
            cfg.instance_id = "conf-counter-c";
            cfg.user_id = "user-nguyen";
            cfg.display_name = "Nguyen";
            cfg.channel_id = "chan-general";
            cfg.viewport_width = 480.0f;
            cfg.viewport_height = 700.0f;
            cfg.require_developer_sig = true;
            cfg.require_registry_sig = true;
            cfg.trusted_developer_keys = &dev_keys;
            cfg.trusted_registry_keys = &reg_keys;

            auto host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), cfg);

            auto find_btn = [&](const std::string& needle) -> uint32_t {
                for (const auto& d : host->view_model.descriptors()) {
                    if (d.kind != node_kind::BUTTON) continue;
                    const HostNode* n = host->view_model.tree.get_node(d.node_id);
                    if (!n) continue;
                    auto it = n->props.find(prop_id::LABEL);
                    if (it != n->props.end() && it->second.value.kind == TlvValue::Kind::StringRef &&
                        it->second.value.text.find(needle) != std::string::npos) {
                        return d.node_id;
                    }
                }
                throw std::runtime_error("Counter button not found: " + needle);
            };

            uint32_t inc_id = find_btn("Increment");
            uint32_t share_id = find_btn("Share Count");
            host->press_button(inc_id);
            host->press_button(inc_id);
            host->press_button(share_id);

            auto kv_count = host->kv.get("count");
            JsonValue posted = JsonValue::array();
            for (const auto& c : host->posted_cards) posted.push_back(c);
            JsonValue commits_arr = JsonValue::array();
            for (const auto& c : host->applied_commits) {
                commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
            }

            JsonValue out = JsonValue::object();
            out.set("manifest_id", JsonValue(host->manifest.id));
            out.set("wasm_engine_mode", JsonValue(wamr_engine_mode()));
            out.set("commit_seq", JsonValue(host->view_model.tree.commit_seq()));
            out.set("node_count", JsonValue(static_cast<uint64_t>(host->view_model.tree.node_count())));
            out.set("kv_count", kv_count ? JsonValue(*kv_count) : JsonValue::null());
            out.set("posted_cards", std::move(posted));
            out.set("layout_descriptors", host->view_model.descriptors_json());
            out.set("commits_b64", std::move(commits_arr));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc == 3 && std::string(argv[1]) == "--verify-chess-turns") {
            auto mza_bytes = read_file_bytes(argv[2]);
            auto auth_kp = generate_keypair();

            const std::string now_sec = std::to_string(static_cast<long long>(std::time(nullptr)));
            const std::string white_web_app_data =
                "query_id=q-w&user=%7B%22id%22%3A%22user-white%22%2C%22username%22%3A%22alice%22%2C%22display_name%22%3A%22Alice%22%7D&auth_date=" + now_sec + "&signature=c2ln&hash=abcd";
            const std::string black_web_app_data =
                "query_id=q-b&user=%7B%22id%22%3A%22user-black%22%2C%22username%22%3A%22bob%22%2C%22display_name%22%3A%22Bob%22%7D&auth_date=" + now_sec + "&signature=c2ln&hash=ef01";
            std::map<std::string, std::string> session_token_to_color;
            uint64_t session_seq = 0;

            // Authoritative turn-based chess backend state
            std::vector<std::string> board(64, "");
            const char* back_white[8] = {"wR", "wN", "wB", "wQ", "wK", "wB", "wN", "wR"};
            const char* back_black[8] = {"bR", "bN", "bB", "bQ", "bK", "bB", "bN", "bR"};
            for (int c = 0; c < 8; ++c) {
                board[c] = back_black[c];
                board[8 + c] = "bP";
                board[48 + c] = "wP";
                board[56 + c] = back_white[c];
            }
            uint64_t seq = 1;
            std::string turn = "white";
            std::string last_move;

            auto sq_idx = [](const std::string& name) -> int {
                if (name.size() != 2) return -1;
                int f = name[0] - 'a';
                int r = name[1] - '0';
                if (f < 0 || f > 7 || r < 1 || r > 8) return -1;
                return (8 - r) * 8 + f;
            };

            auto build_state_json = [&](const std::string& your_color) {
                JsonValue s = JsonValue::object();
                s.set("seq", JsonValue(seq));
                s.set("turn", JsonValue(turn));
                s.set("yourColor", JsonValue(your_color));
                s.set("lastMove", last_move.empty() ? JsonValue::null() : JsonValue(last_move));
                s.set("status", JsonValue(turn == your_color ? "Your turn" : "Waiting"));
                JsonValue barr = JsonValue::array();
                for (const auto& cell : board) barr.push_back(JsonValue(cell));
                s.set("board", std::move(barr));
                return s.dump(false);
            };

            auto pump_net = [&](CappHost& host) {
                while (true) {
                    auto reqs = host.take_pending_net_requests();
                    if (reqs.empty()) break;
                    for (const auto& req : reqs) {
                        JsonValue net_resp = JsonValue::object();
                        if (req.method == "POST" && req.url.find("/v1/auth/mezon") != std::string::npos) {
                            JsonValue login_body = req.body.has_value() ? parse_json(*req.body) : JsonValue::object();
                            const auto* wad_val = login_body.get("webAppData");
                            const std::string wad = (wad_val && wad_val->is_string()) ? wad_val->as_string() : "";
                            std::string color;
                            if (wad == white_web_app_data) color = "white";
                            else if (wad == black_web_app_data) color = "black";
                            if (color.empty()) {
                                net_resp.set("status", JsonValue(401));
                                net_resp.set("headers", JsonValue::object());
                                net_resp.set("body", JsonValue(R"({"error":"invalid_web_app_data"})"));
                            } else {
                                std::string token = "chess-sess-" + color + "-" + std::to_string(++session_seq);
                                session_token_to_color[token] = color;
                                JsonValue tok_body = JsonValue::object();
                                tok_body.set("accessToken", JsonValue(token));
                                tok_body.set("expiresInSec", JsonValue(300));
                                net_resp.set("status", JsonValue(200));
                                JsonValue hdrs = JsonValue::object();
                                hdrs.set("content-type", JsonValue("application/json"));
                                net_resp.set("headers", std::move(hdrs));
                                net_resp.set("body", JsonValue(tok_body.dump(false)));
                            }
                            host.resolve_net_response(req.req_id, cap_status::OK, net_resp.dump(false));
                            continue;
                        }

                        auto it_auth = req.headers.find("Authorization");
                        if (it_auth == req.headers.end() || it_auth->second.rfind("Bearer ", 0) != 0) {
                            throw std::runtime_error("Missing Bearer token on chess API call");
                        }
                        auto it_tok = session_token_to_color.find(it_auth->second.substr(7));
                        if (it_tok == session_token_to_color.end()) {
                            throw std::runtime_error("Unknown session token in chess runner");
                        }
                        const std::string color = it_tok->second;

                        if (req.method == "GET") {
                            net_resp.set("status", JsonValue(200));
                            net_resp.set("headers", JsonValue::object());
                            net_resp.set("body", JsonValue(build_state_json(color)));
                        } else if (req.method == "POST" && req.body.has_value()) {
                            JsonValue mv = parse_json(*req.body);
                            std::string from = mv.get("from")->as_string();
                            std::string to = mv.get("to")->as_string();
                            uint64_t exp_seq = mv.get("expectedSeq")->as_u64();
                            int fi = sq_idx(from);
                            int ti = sq_idx(to);
                            if (color != turn || exp_seq != seq || fi < 0 || ti < 0 || board[fi].empty()) {
                                net_resp.set("status", JsonValue(409));
                                net_resp.set("headers", JsonValue::object());
                                net_resp.set("body", JsonValue(R"({"error":"conflict"})"));
                            } else {
                                board[ti] = board[fi];
                                board[fi].clear();
                                ++seq;
                                turn = (turn == "white") ? "black" : "white";
                                last_move = from + "->" + to;
                                net_resp.set("status", JsonValue(200));
                                net_resp.set("headers", JsonValue::object());
                                net_resp.set("body", JsonValue(build_state_json(color)));
                            }
                        } else {
                            throw std::runtime_error("Unexpected HTTP method in chess runner: " + req.method);
                        }
                        host.resolve_net_response(req.req_id, cap_status::OK, net_resp.dump(false));
                    }
                }
            };

            auto find_btn_by_a11y = [](const CappHost& host, const std::string& a11y_or_label) -> uint32_t {
                for (const auto& d : host.view_model.descriptors()) {
                    if (d.kind != node_kind::BUTTON) continue;
                    if ((d.accessibility_label.has_value() && *d.accessibility_label == a11y_or_label) ||
                        (d.label.has_value() && *d.label == a11y_or_label)) {
                        return d.node_id;
                    }
                }
                throw std::runtime_error("Button not found: " + a11y_or_label);
            };

            HostLaunchConfig w_cfg;
            w_cfg.instance_id = "chess-w";
            w_cfg.user_id = "user-white";
            w_cfg.display_name = "Alice";
            w_cfg.channel_id = "chan-chess";
            w_cfg.viewport_width = 480.0f;
            w_cfg.viewport_height = 800.0f;
            w_cfg.initial_web_app_data = white_web_app_data;

            HostLaunchConfig b_cfg = w_cfg;
            b_cfg.instance_id = "chess-b";
            b_cfg.user_id = "user-black";
            b_cfg.display_name = "Bob";
            b_cfg.initial_web_app_data = black_web_app_data;

            auto white_host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), w_cfg);
            auto black_host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), b_cfg);

            pump_net(*white_host);
            pump_net(*black_host);

            RemoteVideoTracksSnapshot cam_snap;
            cam_snap.call_active = true;
            RemoteVideoTrack cam;
            cam.track_id = "cam-black";
            cam.participant_scoped_id = "peer-black";
            cam.display_name = "Bob";
            cam.source = RemoteVideoTrackSource::Camera;
            cam.enabled = true;
            cam.muted = false;
            cam_snap.tracks.push_back(std::move(cam));
            white_host->set_remote_video_tracks(std::move(cam_snap));

            // Turn 1: White moves e2 -> e4
            white_host->press_button(find_btn_by_a11y(*white_host, "square-e2"));
            white_host->press_button(find_btn_by_a11y(*white_host, "square-e4"));
            pump_net(*white_host);

            // Black interval timer fires at 1500ms -> polls seq 2 and renders White's move
            black_host->tick_timers(1500);
            pump_net(*black_host);

            // Turn 2: Black moves e7 -> e5
            black_host->press_button(find_btn_by_a11y(*black_host, "square-e7"));
            black_host->press_button(find_btn_by_a11y(*black_host, "square-e5"));
            pump_net(*black_host);

            // White interval timer fires at 1500ms -> polls seq 3 and renders Black's move
            white_host->tick_timers(1500);
            pump_net(*white_host);

            // White shares move card to chat
            white_host->press_button(find_btn_by_a11y(*white_host, "Share Move"));

            JsonValue cards = JsonValue::array();
            for (const auto& c : white_host->posted_cards) cards.push_back(c);
            JsonValue commits_arr = JsonValue::array();
            for (const auto& c : white_host->applied_commits) {
                commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
            }

            JsonValue out = JsonValue::object();
            out.set("manifest_id", JsonValue(white_host->manifest.id));
            out.set("wasm_engine_mode", JsonValue(wamr_engine_mode()));
            out.set("final_seq", JsonValue(seq));
            out.set("final_turn", JsonValue(turn));
            out.set("last_move", JsonValue(last_move));
            out.set("white_commit_seq", JsonValue(white_host->view_model.tree.commit_seq()));
            out.set("black_commit_seq", JsonValue(black_host->view_model.tree.commit_seq()));
            out.set("white_node_count", JsonValue(static_cast<uint64_t>(white_host->view_model.tree.node_count())));
            out.set("white_posted_cards", std::move(cards));
            out.set("white_video_bindings", white_host->active_video_tile_bindings_json());
            out.set("white_commits_b64", std::move(commits_arr));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc < 3) {
            std::cerr << "Usage: conformance_runner <mza_path> <keys_json_path>\n";
            return 1;
        }

        auto mza_bytes = read_file_bytes(argv[1]);
        auto keys_raw = read_file_bytes(argv[2]);
        JsonValue keys_val = parse_json(std::string_view(
            reinterpret_cast<const char*>(keys_raw.data()), keys_raw.size()));

        std::map<std::string, std::string> dev_keys;
        std::map<std::string, std::string> reg_keys;
        if (const auto* d = keys_val.get("developer"); d && d->is_object()) {
            for (const auto& kv : d->as_object()) {
                if (kv.second.is_string()) dev_keys[kv.first] = kv.second.as_string();
            }
        }
        if (const auto* r = keys_val.get("registry"); r && r->is_object()) {
            for (const auto& kv : r->as_object()) {
                if (kv.second.is_string()) reg_keys[kv.first] = kv.second.as_string();
            }
        }

        HostLaunchConfig cfg;
        cfg.instance_id = "conf-inst-1";
        cfg.user_id = "user-nguyen";
        cfg.display_name = "Nguyen";
        cfg.channel_id = "chan-general";
        cfg.viewport_width = 480.0f;
        cfg.viewport_height = 700.0f;
        cfg.require_developer_sig = true;
        cfg.require_registry_sig = true;
        cfg.trusted_developer_keys = &dev_keys;
        cfg.trusted_registry_keys = &reg_keys;

        auto host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), cfg);

        auto descriptors = host->view_model.descriptors();
        std::optional<uint32_t> inc_btn_id;
        std::optional<uint32_t> share_btn_id;
        std::optional<uint32_t> input_id;

        for (const auto& d : descriptors) {
            if (d.kind == node_kind::BUTTON) {
                const HostNode* n = host->view_model.tree.get_node(d.node_id);
                if (n) {
                    auto it = n->props.find(prop_id::LABEL);
                    if (it != n->props.end() && it->second.value.kind == TlvValue::Kind::StringRef) {
                        const std::string& txt = it->second.value.text;
                        if (txt.find("Cleared Blockers") != std::string::npos) inc_btn_id = d.node_id;
                        if (txt == "Share to Chat") share_btn_id = d.node_id;
                    }
                }
            } else if (d.kind == node_kind::INPUT && !input_id.has_value()) {
                input_id = d.node_id;
            }
        }
        if (!inc_btn_id) throw std::runtime_error("Missing increment button");
        if (!share_btn_id) throw std::runtime_error("Missing share button");
        if (!input_id) throw std::runtime_error("Missing input node");

        host->press_button(*inc_btn_id);
        host->commit_input_text(*input_id, "tiee", true);
        host->commit_input_text(*input_id, "tiếng Việt", false);
        host->press_button(*share_btn_id);
        host->update_env(480.0f, 700.0f, LayoutDir::Rtl, 1, "vi-VN");

        auto kv_count = host->kv.get("count");
        JsonValue posted = JsonValue::array();
        for (const auto& c : host->posted_cards) posted.push_back(c);

        JsonValue commits_arr = JsonValue::array();
        for (const auto& c : host->applied_commits) {
            commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
        }

        JsonValue out = JsonValue::object();
        out.set("manifest_id", JsonValue(host->manifest.id));
        out.set("wasm_engine_mode", JsonValue(wamr_engine_mode()));
        out.set("commit_seq", JsonValue(host->view_model.tree.commit_seq()));
        out.set("node_count", JsonValue(static_cast<uint64_t>(host->view_model.tree.node_count())));
        out.set("kv_count", kv_count ? JsonValue(*kv_count) : JsonValue::null());
        out.set("posted_cards", std::move(posted));
        out.set("layout_descriptors", host->view_model.descriptors_json());
        out.set("commits_b64", std::move(commits_arr));
        std::cout << out.dump(false) << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "conformance_runner error: " << e.what() << "\n";
        return 1;
    }
}
