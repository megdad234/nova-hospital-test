'use strict';
// Workstation improvements: preserve the API contracts and all previously saved transactions.
const existingCatalog=catalog;
catalog=function(){return madarMasterCatalogView();};
function filterMasterProducts(){
 const key=v('master-product-search').trim().toLocaleLowerCase();
 document.querySelectorAll('#content .tablewrap tbody tr').forEach(row=>{row.hidden=!!key&&!row.textContent.toLocaleLowerCase().includes(key)});
}
