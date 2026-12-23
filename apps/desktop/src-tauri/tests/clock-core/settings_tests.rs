use crate::settings::Settings;

fn load(server: &str) -> Settings {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("settings.json"),
        serde_json::json!({ "webapp_url": server, "language": "de" }).to_string(),
    )
    .unwrap();
    Settings::load(directory.path()).unwrap()
}

#[test]
fn a_new_installation_uses_the_hosted_server() {
    let directory = tempfile::tempdir().unwrap();
    assert_eq!(
        Settings::load(directory.path()).unwrap().webapp_url,
        "https://time.offdot.eu"
    );
}

#[test]
fn a_stored_retired_default_moves_to_the_hosted_server_and_keeps_other_preferences() {
    for retired in ["https://ui.z8-time.app", "https://ui.z8-time.app/"] {
        let settings = load(retired);
        assert_eq!(settings.webapp_url, "https://time.offdot.eu");
        assert_eq!(settings.language, "de");
    }
}

#[test]
fn a_chosen_server_stays_unchanged() {
    for chosen in [
        "https://acme.ui.z8-time.app",
        "https://workforce.example.org",
        "https://ui.z8-time.app.example.org",
        "http://localhost:3000",
        "",
    ] {
        assert_eq!(load(chosen).webapp_url, chosen);
    }
}
