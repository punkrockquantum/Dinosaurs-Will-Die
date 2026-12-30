# Multi-Site Opportunity Playbook V7.2 - Code Part 08/08

This is a consecutive segment of the original standalone HTML source. Keep parts in numerical order.

````html
 with stored draft?')){D=snapshot;siteEdit=-1;addSiteMode=false;mapFocus='auto';go('overview');note('Draft restored')}}catch(e){alert('Restore failed: '+e.message)}}
function downloadJSON(){try{const text=document.getElementById('exportText').value;validate(JSON.parse(text));download('multi_site_opportunity_v7.json',text,'application/json;charset=utf-8');note('JSON backup downloaded')}catch(e){alert('Download failed: '+e.message)}}
function nbaGo(i){const x=nextBestActions()[i];if(!x)return;nbaToggle(false);if(x.source){const target=x.source;if(target.startsWith('tasks.')||target.startsWith('risks.')||target.startsWith('decisions.')){D.uiLevel='Advanced';go('tasks');requestAnimationFrame(()=>document.getElementById(`v7-${target.startsWith('tasks.')?'task':target.startsWith('risks.')?'risk':'decision'}-${target.split('.')[1]}`)?.scrollIntoView({block:'center'}));return}if(target.startsWith('checks.')){D.uiLevel='Advanced';phase=Number(target.split('.')[1]);go('assessment');return}if(target.startsWith('milestones.')||target.startsWith('closure.')){D.uiLevel='Advanced';go('closure');return}}if(x.target==='assessment'&&x.site){D.uiLevel='Advanced';const i=D.sites.findIndex(s=>s.code===x.site);if(i>=0){siteEdit=i;sitePart='Feasibility';go('setup');return}}go(x.target)}

render();
</script></body></html>

````
