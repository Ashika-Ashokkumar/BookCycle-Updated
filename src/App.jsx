import { useRef, useState } from "react"

function App() {
  const iframeRef = useRef(null)
  const [page, setPage] = useState("/stitch/home.html")

  const routes = {
    home: "/stitch/home.html",
    "find-material": "/stitch/find-material.html",
    "offer-material": "/stitch/offer-material.html",
    "my-listings": "/stitch/my-listings.html",
    "my-requests": "/stitch/my-requests.html",
    profile: "/stitch/profile.html",
    notifications: "/stitch/notifications.html",
    "material-details": "/stitch/material-details.html",
    "request-material": "/stitch/request-material.html",
    "login": "/stitch/login.html",
    "register": "/stitch/register.html",
    "recycler-registration": "/stitch/recycler-registration.html",
    "recycler-login": "/stitch/recycler-login.html",
    "recycler-dashboard": "/stitch/recycler-dashboard.html",
    "recyclable-materials": "/stitch/recyclable-materials.html",
    "collection-requests": "/stitch/collection-requests.html",
    "completed-collections": "/stitch/completed-collections.html",
    "collection-request-details": "/stitch/collection-request-details.html",
    "collection-confirmation": "/stitch/collection-confirmation.html",
    "admin-login": "/stitch/admin-login.html",
    "admin-dashboard": "/stitch/admin-dashboard.html",
    "dashboard": "/stitch/admin-dashboard.html",
    "users": "/stitch/user-management.html",
    "materials": "/stitch/material-management.html",
    "requests": "/stitch/request-management.html",
    "reports": "/stitch/reports-complaints.html",
    "recycler-verification": "/stitch/recycler-verification.html",
    "account-access": "/stitch/account-access.html",
  }

  const handleLoad = () => {
    const iframe = iframeRef.current

    if (!iframe) return

    const doc = iframe.contentDocument

    if (!doc) return

    const links = doc.querySelectorAll("a[data-path]")

    links.forEach((link) => {
      link.onclick = (event) => {
        const path = link.getAttribute("data-path")

        if (routes[path]) {
          event.preventDefault()
          setPage(routes[path])
        }
      }
    })
  }

  return (
    <iframe
      ref={iframeRef}
      src={page}
      title="BookCycle"
      onLoad={handleLoad}
      style={{
        width: "100%",
        height: "100vh",
        border: "none",
      }}
    />
  )
}

export default App