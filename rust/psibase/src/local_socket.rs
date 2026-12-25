use reqwest::Url;

pub fn apply_proxy(
    builder: reqwest::ClientBuilder,
    proxy: &Option<Url>,
) -> Result<reqwest::ClientBuilder, anyhow::Error> {
    if let Some(url) = proxy {
        if url.scheme() == "unix" {
            #[cfg(unix)]
            {
                Ok(builder.unix_socket(url.path()))
            }
            #[cfg(not(unix))]
            {
                Err(anyhow::anyhow!("Unix domain sockets are not supported on this platform"))
            }
        } else {
            Ok(builder.proxy(reqwest::Proxy::http(url.as_str())?))
        }
    } else {
        Ok(builder)
    }
}
