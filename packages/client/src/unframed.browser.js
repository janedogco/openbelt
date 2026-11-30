{
  const search = location.search.replace(new RegExp("[?&]" + __FRAMED_QUERY__ + "$"), "")

  if (search !== location.search)
    history.replaceState(history.state, "", location.pathname + search + location.hash)
}
