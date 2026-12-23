#[cfg(all(test, target_family = "wasm"))]
mod tests {
    #[psibase::test_case(packages("Branding"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::tables::NetworkName;
    use psibase::AccountNumber;

    #[test]
    fn test_default_network_name_is_muabase() {
        assert_eq!(NetworkName::default().name, "muabase");
    }

    #[test]
    fn test_network_name_validates_as_exact_account_number() {
        assert!(AccountNumber::from_exact("muabase").is_ok());
        assert!(AccountNumber::from_exact("my-network").is_ok());
        assert!(AccountNumber::from_exact("Invalid Name!").is_err());
    }

    #[test]
    fn test_branding_schema_is_slimmed_to_host_name_utility() {
        let schema = psibase::create_schema::<crate::Wrapper>();
        assert_eq!(schema.service, psibase::account!("branding"));
        assert!(schema
            .actions
            .contains_key(&psibase::MethodString("setNetworkName".into())));
        assert!(schema
            .actions
            .contains_key(&psibase::MethodString("serveSys".into())));
        assert!(!schema
            .actions
            .contains_key(&psibase::MethodString("setTerminologyLocale".into())));
        assert!(schema
            .history
            .contains_key(&psibase::MethodString("networkNameChanged".into())));
        assert!(!schema
            .history
            .contains_key(&psibase::MethodString("terminologyLocaleChanged".into())));
    }
}
